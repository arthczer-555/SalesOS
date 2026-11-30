// Textes Slack du flux #1y-new-meetings (en anglais : c'est le produit).
// Depuis le 30/11, le commercial crée la carte lui-même dans HubSpot : le bot ne
// répond à une annonce que si elle n'a pas de carte (rappel de la créer dans
// HubSpot + proposition de le faire, ✅) ou s'il doute (question). Un seul
// message du bot, mis à jour à chaque correction, puis remplacé par l'issue.

import { hubspotDealUrl } from "@/lib/hubspot/urls";
import { dealOriginLabel } from "@/lib/leads/origin";
import { stripEmDashes } from "@/lib/no-em-dash";
import { MEETINGS_CHANNEL_NAME } from "./config";
import { replyDecision, SILENT_REASON_LABELS, type SilentReason } from "./decision";
import type { AnnouncementRow, FieldSource, MissingField, Proposal } from "./types";

/** Consigne commune : la bonne pratique est de créer la carte soi-même dans HubSpot. */
export const CREATE_CARD_IN_HUBSPOT = "Create the card in HubSpot (Prospection › R1 scheduled)";

const MISSING_LABELS: Record<MissingField, string> = {
  email: "the contact's email",
  owner: "the owner",
  source: "the source (inbound, outbound, referral, event...)",
  partner: "the referring partner",
  company: "the company",
  date: "the meeting date",
};

/** Ce qui manque, en mots simples (proposition, réponses du fil, rappel). */
export function missingText(missing: readonly MissingField[]): string {
  return missing.map((m) => MISSING_LABELS[m]).join(", ");
}

// Provenance affichée seulement quand elle rassure (lead inbound, HubSpot).
const SOURCE_LABELS: Partial<Record<FieldSource, string>> = {
  lead: "from the inbound lead",
  hubspot: "from HubSpot",
};

export function formatMeetingDate(date: string | null, time: string | null): string | null {
  if (!date) return null;
  const d = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  const day = d.toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" });
  return time ? `${day}, ${time}` : day;
}

/** Décalage de Paris (minutes) à un instant donné. */
function parisOffsetMinutes(at: Date): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return Math.round((Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute")) - at.getTime()) / 60_000);
}

/** Date (AAAA-MM-JJ) et heure (HH:MM, Paris) du meeting en ISO, pour r1_date. Sans heure : minuit à Paris. */
export function meetingDateTimeIso(date: string | null, time: string | null): string | null {
  const d = (date ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!d) return null;
  const t = (time ?? "").match(/^(\d{1,2})[:h](\d{2})/);
  const guess = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), t ? Number(t[1]) : 0, t ? Number(t[2]) : 0);
  if (Number.isNaN(guess)) return null;
  return new Date(guess - parisOffsetMinutes(new Date(guess)) * 60_000).toISOString();
}

const link = (url: string | null, label: string) => (url ? `<${url}|${label}>` : label);
const cardLink = (card: { id: string; name: string }) => link(hubspotDealUrl(card.id), card.name);
const warn = (label: string) => `:warning: ${label}`;

function testHeader(row: AnnouncementRow, posterName: string | null): string | null {
  if (row.mode !== "test") return null;
  return row.source_kind === "mirror"
    ? `:test_tube: *Test* · post by ${posterName ?? "someone"} in #${MEETINGS_CHANNEL_NAME} (${link(row.slack_permalink, "original")}). A ✅ creates a TEST card, not a real one.`
    : ":test_tube: *Test* · a ✅ creates a TEST card, not a real one.";
}

/** Pas de carte : petit rappel de la créer dans HubSpot, et ce que le bot créerait sur un ✅. */
function noCardLines(p: Proposal): string[] {
  const c = p.contacts[0];
  const cta = p.missing.length ? `reply here with ${missingText(p.missing)} and I'll create it` : "react ✅ and I'll create it";
  const who = c?.name ? `${c.name}${c.title ? `, ${c.title}` : ""}` : warn("not found");
  const from = c?.emailSource ? SOURCE_LABELS[c.emailSource] : null;
  const email = c?.email ? `${c.email}${from ? ` (${from})` : ""}` : warn("missing");
  const more = p.contacts.length > 1 ? ` (+${p.contacts.length - 1} more)` : "";
  const label = p.origin ? dealOriginLabel(p.origin) : null;
  const detail = p.sourceDetail && label && !p.sourceDetail.toLowerCase().includes(label.toLowerCase()) ? ` (${p.sourceDetail})` : "";
  const owner = p.owner?.name ? `${p.owner.name}${p.owner.source === "runner" ? " (runs the meeting)" : ""}` : warn("missing");
  // Un champ par ligne (même mise en forme que l'annonce d'une carte créée à la main).
  const lines = [
    `:wave: No card in HubSpot yet for this meeting. ${CREATE_CARD_IN_HUBSPOT}, or ${cta}:`,
    `*Contact:* ${who}${more}`,
    `*Email:* ${email}`,
    `*Company:* ${p.company.name ?? warn("missing")}`,
    `*Meeting date:* ${formatMeetingDate(p.meetingDate, p.meetingTime) ?? warn("missing")}`,
    `*Owner:* ${owner}`,
    `*Source:* ${label ? `${label}${detail}` : warn("missing")}`,
  ];
  if (p.referringPartner) lines.push(`*Partner:* ${p.referringPartner}`);
  lines.push(`*Sale type:* ${p.saleType === "rfp" ? "RFP" : "Direct"}`);
  for (const w of [...p.uncertain, ...p.warnings].slice(0, 3)) lines.push(`:information_source: ${w}`);
  if (p.lookupFailed) lines.push(":information_source: I couldn't fully check HubSpot and the inbound leads: some details may be missing.");
  return lines;
}

/** Carte trouvée par une identification incertaine : une seule question. */
function doubtLines(p: Proposal): string[] {
  const card = p.existingCard;
  if (!card) return [];
  const owner = card.ownerName ? ` (owner ${card.ownerName})` : "";
  return [
    `:thinking_face: Is this meeting for the open card ${cardLink(card)}${owner}? React ✅ if it is. New opportunity? ${CREATE_CARD_IN_HUBSPOT}, or reply "new card".`,
    ...p.uncertain.slice(0, 2).map((u) => `:information_source: ${u}`),
  ];
}

/**
 * Message du bot pour la proposition en cours (posté seulement s'il n'y a pas
 * de carte ou en cas de doute, puis mis à jour à chaque correction du fil).
 */
export function renderProposal(row: AnnouncementRow, p: Proposal, posterName: string | null): string {
  const d = replyDecision(row.extraction, p);
  const lines: string[] = [];
  const head = testHeader(row, posterName);
  if (head) lines.push(head);
  if (d.kind === "doubt") lines.push(...doubtLines(p));
  else if (d.kind === "silent" && d.reason === "open_card" && p.existingCard) lines.push(`:white_check_mark: Card already open in HubSpot: ${cardLink(p.existingCard)}. Nothing to do.`);
  else if (d.kind === "silent") lines.push(`:speech_balloon: No card needed (${SILENT_REASON_LABELS[d.reason]}).`);
  else lines.push(...noCardLines(p));
  return stripEmDashes(lines.join("\n"));
}

/** Mode test : ce que le bot aurait fait en se taisant (une ligne dans le DM de la personne qui teste). */
export function renderSilentTestLine(row: AnnouncementRow, reason: SilentReason, p: Proposal | null, posterName: string | null): string {
  const card = reason === "open_card" && p?.existingCard ? ` ${cardLink(p.existingCard)}${p.existingCard.on === "company" ? " on the company" : ""}` : "";
  const dup = reason === "duplicate" && p?.duplicateOf ? `, ${link(p.duplicateOf.permalink, "first post")}` : "";
  const what = `the bot stays silent (${SILENT_REASON_LABELS[reason]}${card}${dup}).`;
  return stripEmDashes(
    row.source_kind === "mirror"
      ? `:test_tube: Test · post by ${posterName ?? "someone"} in #${MEETINGS_CHANNEL_NAME} (${link(row.slack_permalink, "original")}): ${what}`
      : `:test_tube: Test: ${what}`,
  );
}

export type Outcome =
  | { kind: "created"; dealId: string; dealName: string; actor: string; ownerName: string | null; test: boolean }
  | { kind: "created_in_hubspot"; dealId: string; dealName: string; creatorName: string | null; test: boolean }
  | { kind: "linked"; dealId: string | null; dealName: string; actor: string; test: boolean }
  | { kind: "skipped"; actor: string }
  | { kind: "expired" }
  | { kind: "cancelled" }
  | { kind: "failed"; reason: string };

/** Texte qui remplace la proposition une fois la décision prise. */
export function renderOutcome(p: Proposal | null, o: Outcome): string {
  const summary = p ? `${p.contacts[0]?.name ?? "contact"}${p.company.name ? ` (${p.company.name})` : ""}${p.meetingDate ? `, ${formatMeetingDate(p.meetingDate, p.meetingTime)}` : ""}` : "this meeting";
  switch (o.kind) {
    case "created":
      return stripEmDashes(
        [
          `:white_check_mark: *${o.test ? "TEST card created" : "Card created"}* by <@${o.actor}>: ${link(hubspotDealUrl(o.dealId), o.dealName)}`,
          "*Stage:* R1 scheduled",
          o.ownerName ? `*Owner:* ${o.ownerName}` : null,
          `*Meeting:* ${summary}`,
          o.test ? ":test_tube: Test card, assigned to you." : null,
        ]
          .filter(Boolean)
          .join("\n"),
      );
    case "created_in_hubspot":
      return stripEmDashes(`:white_check_mark: ${o.test ? "TEST card" : "Card"} created in HubSpot by ${o.creatorName ?? "a teammate"}: ${link(hubspotDealUrl(o.dealId), o.dealName)}.`);
    case "linked":
      return stripEmDashes(`:link: Linked to ${o.dealId ? link(hubspotDealUrl(o.dealId), o.dealName) : o.dealName} by <@${o.actor}>${o.test ? " (test: nothing written)" : ""}.`);
    case "skipped":
      return `:x: Skipped by <@${o.actor}>: no card created for ${summary}.`;
    case "expired":
      return stripEmDashes(`:hourglass: Expired: no card created for ${summary}. ${CREATE_CARD_IN_HUBSPOT} if the meeting is on.`);
    case "cancelled":
      return `:wastebasket: Post deleted: no card created for ${summary}.`;
    case "failed":
      return stripEmDashes(`:warning: The card could not be created for ${summary}. React ✅ to try again, or ${CREATE_CARD_IN_HUBSPOT.charAt(0).toLowerCase()}${CREATE_CARD_IN_HUBSPOT.slice(1)}.`);
  }
}

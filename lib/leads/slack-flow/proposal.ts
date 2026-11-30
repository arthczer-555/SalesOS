// La proposition du bot (calculée depuis l'analyse IA du lead et les
// corrections du fil) et ses textes Slack. Produit en anglais, 3 à 5 lignes,
// sans tiret long.

import { hubspotContactUrl, hubspotDealUrl } from "@/lib/hubspot/urls";
import { DEFAULT_DEAL_ORIGIN, DEFAULT_SALE_TYPE, OFFER_TYPES, SALE_TYPES, dealOriginLabel, isOfferType, originNeedsPartner, type OfferType } from "@/lib/leads/origin";
import type { LeadAnalysis } from "@/lib/marketing-types";
import { cleanEmail } from "@/lib/meetings/extract";
import { stripEmDashes } from "@/lib/no-em-dash";
import { LEADS_CHANNEL_NAME } from "./config";
import type { LeadOverrides, LeadProposal, MissingField } from "./types";

const MISSING_LABELS: Record<MissingField, string> = {
  email: "the contact's email",
  company: "the company",
  partner: "the referring partner (required for this Source)",
};

export const missingText = (missing: readonly MissingField[]) => missing.map((m) => MISSING_LABELS[m]).join(", ");

/** Canaux marketing de l'analyse (libellés internes FR) en anglais. */
const CHANNEL_LABELS: Record<string, string> = {
  Recommandation: "Referral",
  "Évènement": "Event",
  Presse: "Press",
  Autre: "Other",
};

const offerLabel = (offers: readonly OfferType[]) => offers.map((o) => OFFER_TYPES.find((t) => t.value === o)?.label ?? o).join(", ");

export function buildProposal(analysis: LeadAnalysis | null, overrides: LeadOverrides, formTitle: string | null): LeadProposal {
  const contactEmail = cleanEmail(overrides.contactEmail ?? analysis?.extracted_email ?? "") || null;
  const contactName = (overrides.contactName ?? analysis?.extracted_name ?? "").trim() || null;
  const companyName = (overrides.companyName ?? analysis?.extracted_company ?? "").trim() || null;
  const origin = overrides.origin ?? DEFAULT_DEAL_ORIGIN;
  const referringPartner = overrides.referringPartner?.trim() || null;
  const offerTypes = overrides.offerTypes ?? (analysis?.offer_types ?? []).filter(isOfferType);
  const openDeal = analysis?.hubspot_deal_id && analysis.deal_is_closed !== true ? { id: analysis.hubspot_deal_id, name: analysis.deal_name ?? null } : null;

  const missing: MissingField[] = [];
  if (!contactEmail) missing.push("email");
  if (!companyName) missing.push("company");
  if (originNeedsPartner(origin) && !referringPartner) missing.push("partner");

  return {
    analysisId: analysis?.id ?? null,
    formTitle,
    contactName,
    contactEmail,
    companyName,
    origin,
    referringPartner,
    offerTypes: [...new Set(offerTypes)],
    saleType: overrides.saleType ?? DEFAULT_SALE_TYPE,
    marketingChannel: analysis?.extracted_source ?? null,
    hubspotContactId: analysis?.hubspot_contact_id ?? null,
    hubspotOwnerName: analysis?.contact_owner_name ?? analysis?.hubspot_lead_owner_name ?? null,
    openCard: openDeal,
    missing,
  };
}

/** "Christin Solke (apetito)" : qui est le lead, pour les rappels et les issues. */
export function leadLabel(p: LeadProposal | null): string {
  if (!p) return "this lead";
  const who = p.contactName ?? p.contactEmail ?? "this lead";
  return p.companyName ? `${who} (${p.companyName})` : who;
}

export interface RenderContext {
  mode: "test" | "live";
  /** Personne taguée en tête de la proposition (Quentin en vrai, personne en test). */
  deciderSlackId: string | null;
  leadPermalink: string | null;
}

export function renderProposal(p: LeadProposal, ctx: RenderContext, failure?: string | null): string {
  const lines: string[] = [];
  if (ctx.mode === "test") {
    lines.push(`:test_tube: *Test* · lead from #${LEADS_CHANNEL_NAME}${ctx.leadPermalink ? ` (<${ctx.leadPermalink}|original>)` : ""}. Only you can validate here: the task goes on the TEST contact.`);
  }
  const tag = ctx.mode === "live" && ctx.deciderSlackId ? `<@${ctx.deciderSlackId}> ` : "";
  lines.push(`${tag}:inbox_tray: *New lead: create the contact and a call task?*`);

  const who = [p.contactName ? `*${p.contactName}*` : null, p.contactEmail ?? ":warning: no email", p.companyName ?? ":warning: no company"].filter(Boolean).join(" · ");
  const known = p.hubspotContactId ? ` · in HubSpot${p.hubspotOwnerName ? ` (owner ${p.hubspotOwnerName})` : ""}` : "";
  lines.push(`${who}${known}`);

  const channel = p.marketingChannel ? ` (${CHANNEL_LABELS[p.marketingChannel] ?? p.marketingChannel})` : "";
  const partner = p.referringPartner ? ` · *Partner:* ${p.referringPartner}` : "";
  const sale = SALE_TYPES.find((s) => s.value === p.saleType)?.label ?? p.saleType;
  lines.push(`*Source:* ${dealOriginLabel(p.origin)}${channel}${partner} · *Offer:* ${p.offerTypes.length ? offerLabel(p.offerTypes) : "not specified"} · *Sale type:* ${sale}`);

  if (p.openCard) {
    const url = hubspotDealUrl(p.openCard.id);
    const name = p.openCard.name ?? p.openCard.id;
    lines.push(`:information_source: Open card: ${url ? `<${url}|${name}>` : name}`);
  }
  if (p.missing.length) lines.push(`:warning: Missing: ${missingText(p.missing)}. Reply here with it.`);
  if (failure) lines.push(`:warning: Not created: ${failure}. Tag the owner again to retry, or validate it in CoachelloHQ (Marketing › Leads).`);
  lines.push("Tag the owner here to validate and assign it to them. ❌ to reject. Something wrong? Reply here.");
  return stripEmDashes(lines.join("\n"));
}

export type Outcome =
  | { kind: "validated"; actorSlackId: string; ownerName: string; due: string | null; contactId: string | null; test: boolean; reassigned?: boolean }
  | { kind: "rejected"; actorSlackId: string }
  | { kind: "web_validated"; actorName: string | null; ownerName: string | null }
  | { kind: "web_rejected"; actorName: string | null };

/** Texte qui remplace la proposition une fois la décision prise. */
export function renderOutcome(p: LeadProposal | null, o: Outcome): string {
  const who = leadLabel(p);
  switch (o.kind) {
    case "validated": {
      const url = o.contactId ? hubspotContactUrl(o.contactId) : null;
      const link = url ? ` · <${url}|${o.test ? "TEST contact" : "HubSpot contact"}>` : "";
      const due = o.due ? ` · due ${o.due}` : "";
      if (o.test) return stripEmDashes(`:test_tube: ✅ *TEST call task created* by <@${o.actorSlackId}> for ${who} · would be assigned to ${o.ownerName} (assigned to you on the TEST contact)${due}${link}`);
      if (o.reassigned) return stripEmDashes(`✅ *Call task reassigned* to ${o.ownerName} by <@${o.actorSlackId}> · ${who}${due}${link}`);
      return stripEmDashes(`✅ *Contact + call task created* by <@${o.actorSlackId}> · ${who} · Owner: ${o.ownerName}${due}${link}`);
    }
    case "rejected":
      return stripEmDashes(`❌ *Rejected* by <@${o.actorSlackId}> · ${who}. Tag an owner here to validate it after all.`);
    case "web_validated":
      return stripEmDashes(`✅ *Validated in CoachelloHQ*${o.actorName ? ` by ${o.actorName}` : ""} · ${who}${o.ownerName ? ` · Owner: ${o.ownerName}` : ""}`);
    case "web_rejected":
      return stripEmDashes(`❌ *Rejected in CoachelloHQ*${o.actorName ? ` by ${o.actorName}` : ""} · ${who}`);
  }
}

// Couche IA du fil d'un lead : comprend ce que Quentin écrit en langage libre
// ("source referral, AI only", "her email is x", "c'est un appel d'offres",
// "not a lead") et le traduit en corrections, rejet, note ou question. Le tag
// de l'owner est lu en code (mentions Slack), jamais par l'IA. Les valeurs sont
// revérifiées en code avant d'entrer dans la proposition.

import { PARTNER_INBOUND_ORIGIN, dealOriginLabel, isOfferType, isSaleType, type DealOrigin, type OfferType, type SaleType } from "@/lib/leads/origin";
import { cleanEmail } from "@/lib/meetings/extract";
import { callStructured } from "@/lib/meetings/llm";
import { stripEmDashes } from "@/lib/no-em-dash";
import type { LeadOverrides, LeadProposal, ThreadLogEntry } from "./types";

export type ThreadIntent = "update" | "reject" | "note" | "question" | "none";

export interface ThreadDecision {
  intent: ThreadIntent;
  overrides: LeadOverrides;
  reply: string;
}

/** Clés proposées à l'IA, traduites en valeurs HubSpot exactes par le code (le tiret de "Partner – inbound lead" ne passe jamais par l'IA). */
const SOURCE_TO_ORIGIN: Record<string, DealOrigin> = {
  inbound: "Inbound",
  outbound: "Outbound",
  referral: "Referral",
  network: "Network",
  events: "Tradeshows",
  partner_coprospecting: "Partnerships",
  partner_inbound: PARTNER_INBOUND_ORIGIN,
  existing_customer: "Existing Customer",
};

const SYSTEM = `You help Quentin (Coachello sales lead) validate an inbound lead in Slack. The bot posted a proposal (create the HubSpot contact and a call task); Quentin answers in the thread, in French or English. He assigns the lead by tagging a colleague: the code reads that tag, you never handle the owner.

Turn his new message into an intent and field updates:
- intent "update": the message corrects or adds information. Fill ONLY the fields it changes, leave the others empty.
- intent "reject": he says the lead must not be created ("not a lead", "spam", "test", "skip", "it's a coach applying", "reject").
- intent "note": useful information that changes no field.
- intent "question": he asks the bot something. Answer it in "reply".
- intent "none": nothing to do (thanks, emoji, a tag alone, chit-chat).

Fields:
- contact_email, contact_name: the prospect (never a Coachello colleague).
- company_name: the prospect's company.
- source_key (HubSpot Source): inbound (came through the website or by itself), outbound, referral, network, events, partner_coprospecting, partner_inbound (a partner sent the lead), existing_customer.
- referring_partner: the partner's name, when a partner is involved.
- offer_types: "ai-roleplay" and/or "human-coaching", only when stated.
- sale_type: "rfp" for a tender / RFP / appel d'offres, "direct" when he says it is not.
- reply: one short English sentence for the thread: what you changed or understood, or the answer. Plain words, no field names. Empty for "none".`;

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    intent: { type: "string", enum: ["update", "reject", "note", "question", "none"] },
    contact_email: { type: "string" },
    contact_name: { type: "string" },
    company_name: { type: "string" },
    source_key: { type: "string", enum: ["", ...Object.keys(SOURCE_TO_ORIGIN)] },
    referring_partner: { type: "string" },
    offer_types: { type: "array", items: { type: "string", enum: ["ai-roleplay", "human-coaching"] } },
    sale_type: { type: "string", enum: ["", "direct", "rfp"] },
    reply: { type: "string" },
  },
  required: ["intent", "contact_email", "contact_name", "company_name", "source_key", "referring_partner", "offer_types", "sale_type", "reply"],
} as const;

type RawDecision = Record<string, unknown>;

const str = (v: unknown) => stripEmDashes(typeof v === "string" ? v.trim() : "");

function summarize(p: LeadProposal | null): string {
  if (!p) return "(no proposal yet)";
  return [
    `contact: ${p.contactName ?? "?"} · email: ${p.contactEmail ?? "missing"} · company: ${p.companyName ?? "missing"}`,
    `source: ${dealOriginLabel(p.origin)}${p.referringPartner ? ` (partner ${p.referringPartner})` : ""} · offer: ${p.offerTypes.join(", ") || "not specified"} · sale type: ${p.saleType}`,
    p.missing.length ? `missing: ${p.missing.join(", ")}` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

export async function interpretThreadMessage(input: {
  text: string;
  authorName: string;
  leadText: string;
  proposal: LeadProposal | null;
  history: ThreadLogEntry[];
}): Promise<ThreadDecision> {
  const history = input.history
    .slice(-6)
    .map((h) => `- ${h.user}: ${h.text}`)
    .join("\n");
  const prompt = [
    `Lead post: """${input.leadText.slice(0, 3000)}"""`,
    `Current proposal:\n${summarize(input.proposal)}`,
    history ? `Earlier messages in the thread:\n${history}` : null,
    `New message from ${input.authorName}: """${input.text}"""`,
  ]
    .filter(Boolean)
    .join("\n\n");
  const raw = await callStructured<RawDecision>({ system: SYSTEM, content: [{ type: "text", text: prompt }], schema: SCHEMA as unknown as Record<string, unknown>, label: "lead_thread", maxTokens: 1000 });
  return sanitizeDecision(raw);
}

export function sanitizeDecision(raw: RawDecision): ThreadDecision {
  const intents: ThreadIntent[] = ["update", "reject", "note", "question", "none"];
  const intent = intents.includes(raw.intent as ThreadIntent) ? (raw.intent as ThreadIntent) : "none";
  const o: LeadOverrides = {};
  const email = cleanEmail(raw.contact_email);
  if (email) o.contactEmail = email;
  if (str(raw.contact_name)) o.contactName = str(raw.contact_name);
  if (str(raw.company_name)) o.companyName = str(raw.company_name);
  const origin = SOURCE_TO_ORIGIN[str(raw.source_key)];
  if (origin) o.origin = origin;
  if (str(raw.referring_partner)) o.referringPartner = str(raw.referring_partner);
  const offers = (Array.isArray(raw.offer_types) ? raw.offer_types : []).filter(isOfferType) as OfferType[];
  if (offers.length) o.offerTypes = [...new Set(offers)];
  if (isSaleType(raw.sale_type)) o.saleType = raw.sale_type as SaleType;
  return { intent, overrides: o, reply: str(raw.reply) };
}

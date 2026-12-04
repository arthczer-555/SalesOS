// Rapprochement d'un meeting Claap avec une carte HubSpot (bascule du 30/11/2026).
//
// Ordre (décision d'Arthur : les leads d'abord, puis les deals) :
//   1. lien Claap vers un deal, vérifié                         -> claap_link
//   1b. meeting annoncé dans #1y-new-meetings et sa carte créée ou reliée
//       par un ✅ (email du contact parmi les participants, date à ±14 jours)
//                                                                -> meeting_announcement
//   2. carte validée dans le Lead Manager pour l'email d'un participant,
//      si elle est ouverte                                        -> lead_manager
//      sinon carte ouverte du contact dans le pipeline Prospection -> participant_email
//   3. carte ouverte du contact dans le pipeline Sales            -> participant_email
//   3b. carte Prospection dont la r1_date (saisie à la création de la carte
//       depuis le 30/11) tombe sur le meeting et dont l'owner y assiste :
//       à 90 min près et seule candidate                         -> r1_date
//       même jour seulement (à confirmer)                         -> r1_date_day
//   3b'. l'entreprise du call donne son nom à UNE seule carte ouverte (titre du
//       meeting ou domaine email), ou sa société HubSpot (même domaine) n'a
//       qu'une carte ouverte (décision d'Arthur du 03/12)        -> company_match
//   3c. meeting Claap précédent avec un des participants, rattaché à une carte
//       encore ouverte (à confirmer)                              -> meeting_history
//   3c'. sinon, meeting CLIENT précédent avec un des participants, rattaché à
//       sa carte cliente (gagnée ou Customer Success, 04/12)      -> meeting_history
//   4. à défaut, l'ancien résolveur (domaine, nom, IA), toujours "à confirmer" ;
//      il ne rend jamais une carte Closed lost (04/12)
//
// "Rapprochement sûr" (seul cas où le SalesOS déplace la carte ou écrit le
// score sans demander) : méthode 1 à 3b' ou choix manuel, une seule carte
// ouverte possible, compte pas déjà client, meeting de vente, prospect présent.
// Une confirmation humaine (méthode `confirmed`) lève les conditions de
// contexte, jamais la relecture de l'étape (faite par moveR1ToScoping).

import { db } from "@/lib/db";
import { hubspotBatchAssociations, hubspotFetch, resolveDealFromParticipants } from "@/lib/hubspot";
import { byRecent, isOpenSalesMotion, listOpenCards, readDealsLite, type DealLite } from "@/lib/hubspot/cards";
import { bestNameMatch, domainLabel, nameMatchStrength } from "./company-match";
import {
  PIPELINE_IDS,
  isClosedStage,
  isCustomerSuccessPipelineId,
  isLostStage,
  isProspectionPipeline,
  isSalesPipeline,
  isTestDealName,
} from "@/lib/hubspot/pipeline-model";

export type MatchMethod =
  | "claap_link"
  | "meeting_announcement"
  | "lead_manager"
  | "participant_email"
  | "r1_date"
  | "r1_date_day"
  | "company_match"
  | "meeting_history"
  | "company_domain"
  | "deal_name"
  | "company_name"
  | "llm_title"
  | "llm_summary"
  | "manual_link"
  | "confirmed";

export const SURE_MATCH_METHODS: ReadonlySet<string> = new Set(["claap_link", "meeting_announcement", "lead_manager", "participant_email", "r1_date", "company_match", "manual_link", "confirmed"]);

/**
 * Méthodes assez solides pour associer sans demander (décision d'Arthur du
 * 03/12/2026). Reste l'intuition de l'IA seule (llm_title, llm_summary).
 */
const TRUSTED_METHODS: ReadonlySet<string> = new Set([...SURE_MATCH_METHODS, "r1_date_day", "meeting_history", "company_domain", "deal_name", "company_name"]);

export const MATCH_METHOD_LABELS: Record<MatchMethod, string> = {
  claap_link: "Claap link",
  meeting_announcement: "meeting announced in #1y-new-meetings",
  lead_manager: "Lead Manager lead",
  participant_email: "participant email",
  r1_date: "R1 date and owner on the card",
  r1_date_day: "R1 date on the same day",
  company_match: "company of the meeting is the name of the card",
  meeting_history: "previous meeting with this contact",
  company_domain: "company domain",
  deal_name: "deal name",
  company_name: "company name",
  llm_title: "AI on the title (to confirm)",
  llm_summary: "AI on the summary (to confirm)",
  manual_link: "chosen manually",
  confirmed: "confirmed by a person",
};

/** Rejeu de test (identifiant d'enregistrement fictif) : ne voit que les cartes "TEST - ". */
export const TEST_RECORDING_PREFIX = "rec_test_";
export const isTestRecording = (recordingId: string | null | undefined) => (recordingId ?? "").startsWith(TEST_RECORDING_PREFIX);

/** Types de meeting de vente (analyse prospect) : seuls ceux-ci peuvent déplacer une carte sans confirmation. */
const SALES_MEETING_KINDS: ReadonlySet<string> = new Set(["discovery_r1", "discovery_deeper", "demo", "negotiation", "closing", "follow_up"]);

// readDealsLite, isOpenSalesMotion et byRecent : lib/hubspot/cards.ts (partagés avec le Lead Manager).

/** Un rejeu de test ne voit que les cartes TEST ; un vrai meeting ne les voit jamais. */
const visibleFor = (testReplay: boolean) => (d: DealLite) => (testReplay ? isTestDealName(d.dealname) : !isTestDealName(d.dealname));

async function contactIdsByEmails(emails: string[]): Promise<string[]> {
  if (!emails.length) return [];
  const res = await hubspotFetch<{ results?: { id: string }[] }>("/crm/v3/objects/contacts/search", "POST", {
    filterGroups: emails.slice(0, 10).map((email) => ({ filters: [{ propertyName: "email", operator: "EQ", value: email }] })),
    properties: ["email"],
    limit: 20,
  });
  return (res.results ?? []).map((c) => String(c.id));
}

/**
 * Emails externes d'un meeting : ni le domaine de la personne qui enregistre,
 * ni un domaine Coachello quel qu'il soit (04/12/2026 : dinal@coachello.ai
 * passait pour un externe, et son passage à un meeting Accenture rattachait
 * un meeting d'investisseur à la carte Accenture par "meeting précédent").
 */
export function externalEmailsOf(participantEmails: string[], recorderEmail: string): string[] {
  const recorderDomain = recorderEmail.split("@")[1]?.toLowerCase();
  return [
    ...new Set(
      participantEmails
        .map((e) => e?.toLowerCase().trim())
        .filter((e): e is string => !!e && e.includes("@") && (!recorderDomain || e.split("@")[1] !== recorderDomain) && !/@coachello\.[a-z.]+$/.test(e)),
    ),
  ];
}

export interface CardMatch {
  dealId: string | null;
  method: MatchMethod | null;
  detail: Record<string, unknown>;
}

/** Étapes 2 et 3 : lead validé, puis carte ouverte du contact (Prospection d'abord, puis Sales). */
async function matchByLeadOrContact(externalEmails: string[], testReplay: boolean): Promise<CardMatch | null> {
  if (!externalEmails.length) return null;
  const visible = visibleFor(testReplay);

  // 2a. Lead validé dans le Lead Manager (colonnes de la migration du 30/11 ; absentes = étape sautée).
  const { data: leadRows, error: leadErr } = await db
    .from("leads")
    .select("id, hubspot_deal_id, contact_email")
    .eq("validation_status", "validated")
    .in("contact_email", externalEmails)
    .not("hubspot_deal_id", "is", null)
    .limit(10);
  if (!leadErr && leadRows?.length) {
    const deals = (await readDealsLite(leadRows.map((r) => r.hubspot_deal_id as string))).filter(isOpenSalesMotion).filter(visible).sort(byRecent);
    if (deals[0]) return { dealId: deals[0].id, method: "lead_manager", detail: { leadIds: leadRows.map((r) => r.id), openCards: deals.length } };
  }

  // 2b / 3. Cartes ouvertes des contacts participants : Prospection, puis Sales.
  const contactIds = await contactIdsByEmails(externalEmails);
  if (!contactIds.length) return null;
  const assoc = await hubspotBatchAssociations("contacts", "deals", contactIds);
  const dealIds = [...new Set([...assoc.values()].flat())];
  const open = (await readDealsLite(dealIds)).filter(isOpenSalesMotion).filter(visible).sort(byRecent);
  const prospection = open.filter((d) => isProspectionPipeline(d.pipeline));
  const sales = open.filter((d) => isSalesPipeline(d.pipeline));
  const pick = prospection[0] ?? sales[0];
  if (!pick) return null;
  return { dealId: pick.id, method: "participant_email", detail: { pipeline: pick.pipeline, openCards: open.length } };
}

const ANNOUNCEMENT_WINDOW_MS = 14 * 86_400_000;

/**
 * 1b. Carte créée (ou reliée) depuis une annonce de #1y-new-meetings : un email
 * de contact de l'annonce est parmi les participants externes, et le meeting a
 * lieu à ±14 jours de la date annoncée (un report est courant). Une annonce de
 * test ne sert qu'aux rejeux de test, et inversement. Table absente = étape sautée.
 */
async function matchByAnnouncement(externalEmails: string[], meetingStartedAt: string | null, testReplay: boolean): Promise<CardMatch | null> {
  if (!externalEmails.length) return null;
  const { data, error } = await db
    .from("meeting_announcements")
    .select("id, hubspot_deal_id, meeting_date, mode")
    .in("status", ["created", "linked"])
    .not("hubspot_deal_id", "is", null)
    .overlaps("contact_emails", externalEmails)
    .order("created_at", { ascending: false })
    .limit(10);
  if (error || !data?.length) return null;
  const startedMs = meetingStartedAt ? Date.parse(meetingStartedAt) : Number.NaN;
  const candidates = (data as { id: string; hubspot_deal_id: string; meeting_date: string | null; mode: string }[])
    .filter((r) => (testReplay ? r.mode === "test" : r.mode === "live"))
    .filter((r) => !r.meeting_date || Number.isNaN(startedMs) || Math.abs(Date.parse(`${r.meeting_date}T12:00:00Z`) - startedMs) <= ANNOUNCEMENT_WINDOW_MS);
  if (!candidates.length) return null;
  const open = (await readDealsLite(candidates.map((c) => c.hubspot_deal_id))).filter(isOpenSalesMotion).filter(visibleFor(testReplay));
  for (const c of candidates) {
    const deal = open.find((d) => d.id === c.hubspot_deal_id);
    if (deal) return { dealId: deal.id, method: "meeting_announcement", detail: { announcementId: c.id, meetingDate: c.meeting_date } };
  }
  return null;
}

/** Emails Coachello du meeting (même domaine que le recorder), recorder inclus. */
function internalEmailsOf(participantEmails: string[], recorderEmail: string): string[] {
  const recorderDomain = recorderEmail.split("@")[1]?.toLowerCase();
  if (!recorderDomain) return [];
  return [
    ...new Set(
      [...participantEmails, recorderEmail]
        .map((e) => e?.toLowerCase().trim())
        .filter((e): e is string => !!e && e.includes("@") && e.split("@")[1] === recorderDomain),
    ),
  ];
}

const R1_TIGHT_MS = 90 * 60_000;
const R1_DAY_MS = 12 * 3_600_000;

/**
 * 3b. La carte Prospection porte la date et l'heure du R1 (r1_date, exigée à la
 * création depuis le 30/11) et son owner assiste au meeting. Sûr seulement si
 * une seule carte a son R1 à 90 min du meeting ; une carte du même jour sans
 * heure qui colle reste à confirmer. Index de recherche HubSpot : quelques
 * minutes de retard sur une carte toute neuve, sans gravité ici (la carte est
 * créée à la prise de rendez-vous, bien avant le meeting).
 */
async function matchByR1Date(internalEmails: string[], meetingStartedAt: string | null, testReplay: boolean): Promise<CardMatch | null> {
  const startedMs = meetingStartedAt ? Date.parse(meetingStartedAt) : Number.NaN;
  if (!internalEmails.length || Number.isNaN(startedMs)) return null;
  const { data } = await db.from("users").select("hubspot_owner_id").in("email", internalEmails).not("hubspot_owner_id", "is", null);
  const ownerIds = [...new Set(((data ?? []) as { hubspot_owner_id: string | null }[]).map((u) => u.hubspot_owner_id).filter((x): x is string => !!x))];
  if (!ownerIds.length) return null;
  const res = await hubspotFetch<{ results?: { id: string; properties: Record<string, string | null> }[] }>("/crm/v3/objects/deals/search", "POST", {
    filterGroups: [
      {
        filters: [
          { propertyName: "pipeline", operator: "EQ", value: PIPELINE_IDS.prospection },
          { propertyName: "hubspot_owner_id", operator: "IN", values: ownerIds },
          { propertyName: "r1_date", operator: "BETWEEN", value: String(startedMs - R1_DAY_MS), highValue: String(startedMs + R1_DAY_MS) },
        ],
      },
    ],
    properties: ["r1_date"],
    limit: 20,
  });
  const r1ById = new Map((res.results ?? []).map((d) => [String(d.id), Date.parse(d.properties.r1_date ?? "")]));
  const open = (await readDealsLite([...r1ById.keys()])).filter(isOpenSalesMotion).filter(visibleFor(testReplay));
  if (!open.length) return null;
  const ranked = open
    .map((d) => ({ deal: d, delta: Math.abs((r1ById.get(d.id) ?? Number.NaN) - startedMs) }))
    .filter((c) => !Number.isNaN(c.delta))
    .sort((a, b) => a.delta - b.delta);
  if (!ranked.length) return null;
  const tight = ranked.filter((c) => c.delta <= R1_TIGHT_MS);
  const detail = { candidates: ranked.length, deltaMinutes: Math.round(ranked[0].delta / 60_000) };
  if (tight.length === 1) return { dealId: tight[0].deal.id, method: "r1_date", detail };
  // Plusieurs R1 à la même heure : la plus proche, à confirmer.
  if (tight.length > 1) return { dealId: tight[0].deal.id, method: "r1_date_day", detail };
  // R1 saisi sans heure (minuit à Paris) le jour du meeting, seule candidate : à
  // confirmer. Une carte AVEC une heure qui ne colle pas n'est pas ce meeting
  // (sinon un meeting partenaire l'après-midi accrocherait le R1 du matin).
  const sameDayDateOnly = ranked.filter((c) => {
    const r1 = r1ById.get(c.deal.id) ?? Number.NaN;
    return parisClock(r1) === "00:00" && parisDay(r1) === parisDay(startedMs);
  });
  if (sameDayDateOnly.length === 1) return { dealId: sameDayDateOnly[0].deal.id, method: "r1_date_day", detail };
  return null;
}

const parisClock = (ms: number) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms));
const parisDay = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date(ms));

/**
 * 3c. Un meeting Claap précédent avec un des participants externes est déjà
 * rattaché à une carte encore ouverte (cas typique : 2e meeting avec une
 * personne qui n'est pas un contact associé à la carte dans HubSpot). Toujours
 * à confirmer : le rattachement précédent a pu se faire par une supposition.
 */
async function matchByMeetingHistory(externalEmails: string[], recordingId: string, testReplay: boolean): Promise<CardMatch | null> {
  if (!externalEmails.length) return null;
  const since = new Date(Date.now() - 365 * 86_400_000).toISOString();
  const found: { id: string; hubspot_deal_id: string; meeting_started_at: string | null; audience: string | null }[] = [];
  for (const email of externalEmails.slice(0, 5)) {
    const { data, error } = await db
      .from("sales_coach_analyses")
      .select("id, hubspot_deal_id, meeting_started_at, claap_recording_id, audience")
      // JSON explicite : .contains() avec un tableau produit un littéral de tableau Postgres, refusé sur du jsonb.
      .filter("participants", "cs", JSON.stringify([{ email }]))
      .not("hubspot_deal_id", "is", null)
      .neq("claap_recording_id", recordingId)
      .gte("created_at", since)
      .order("meeting_started_at", { ascending: false, nullsFirst: false })
      .limit(10);
    if (error) throw new Error(error.message);
    found.push(...((data ?? []) as typeof found));
  }
  if (!found.length) return null;
  const deals = await readDealsLite(found.map((f) => f.hubspot_deal_id));
  const open = deals.filter(isOpenSalesMotion).filter(visibleFor(testReplay));
  if (!open.length) return matchClientHistory(found, deals, testReplay);
  const latest = found
    .filter((f) => open.some((d) => d.id === f.hubspot_deal_id))
    .sort((a, b) => (b.meeting_started_at ?? "").localeCompare(a.meeting_started_at ?? ""))[0];
  if (!latest) return null;
  const distinct = new Set(found.filter((f) => open.some((d) => d.id === f.hubspot_deal_id)).map((f) => f.hubspot_deal_id));
  return { dealId: latest.hubspot_deal_id, method: "meeting_history", detail: { fromAnalysisId: latest.id, openCards: distinct.size } };
}

/**
 * 3c'. Aucune carte de vente ouverte, mais le meeting précédent avec cette
 * personne était un meeting CLIENT rattaché à sa carte cliente (gagnée, ou
 * pipeline Customer Success) : même carte (règle du 04/12/2026). Cas CRFEG :
 * démo du 01/12 à une cliente restée sans carte alors que le meeting du 19/11
 * avec la même personne était sur la carte CRFEG Closed won (ni le contact ni
 * la société ne sont associés à cette carte dans HubSpot).
 */
function matchClientHistory(
  found: { id: string; hubspot_deal_id: string; meeting_started_at: string | null; audience: string | null }[],
  deals: DealLite[],
  testReplay: boolean,
): CardMatch | null {
  const clientCards = deals
    .filter((d) => d.wonFlag || (isCustomerSuccessPipelineId(d.pipeline) && !isLostStage(d.dealstage)))
    .filter(visibleFor(testReplay));
  const latest = found
    .filter((f) => f.audience === "client" && clientCards.some((d) => d.id === f.hubspot_deal_id))
    .sort((a, b) => (b.meeting_started_at ?? "").localeCompare(a.meeting_started_at ?? ""))[0];
  if (!latest) return null;
  return { dealId: latest.hubspot_deal_id, method: "meeting_history", detail: { fromAnalysisId: latest.id, client: true } };
}

/** Entreprises HubSpot dont le domaine est celui d'un participant externe. */
async function companyIdsByDomain(externalEmails: string[]): Promise<string[]> {
  const domains = [...new Set(externalEmails.filter((e) => domainLabel(e)).map((e) => e.split("@")[1].toLowerCase()))].slice(0, 5);
  if (!domains.length) return [];
  const res = await hubspotFetch<{ results?: { id: string }[] }>("/crm/v3/objects/companies/search", "POST", {
    filterGroups: domains.map((d) => ({ filters: [{ propertyName: "domain", operator: "EQ", value: d }] })),
    properties: ["domain"],
    limit: 20,
  });
  return (res.results ?? []).map((c) => String(c.id));
}

/**
 * 3b'. L'entreprise du call est celle d'une carte ouverte : son nom est dans le
 * titre du meeting ou dans un domaine email, ou la société HubSpot du domaine
 * n'a qu'une carte ouverte. Une seule carte possible, sinon rien.
 */
export async function matchByCompany(
  call: { meetingTitle: string | null; externalEmails: string[] },
  testReplay: boolean,
): Promise<CardMatch | null> {
  const visible = visibleFor(testReplay);
  const open = (await listOpenCards()).filter(visible);
  const byName = bestNameMatch(open, call);
  if (byName) return { dealId: byName.id, method: "company_match", detail: { by: "name", card: byName.dealname } };
  // Plusieurs cartes portent ce nom : la société ne départage pas mieux.
  if (open.some((c) => nameMatchStrength(c.dealname, call) > 0)) return null;
  const companyIds = await companyIdsByDomain(call.externalEmails);
  if (!companyIds.length) return null;
  const assoc = await hubspotBatchAssociations("companies", "deals", companyIds);
  const cards = (await readDealsLite([...assoc.values()].flat())).filter(isOpenSalesMotion).filter(visible);
  return cards.length === 1 ? { dealId: cards[0].id, method: "company_match", detail: { by: "domain", card: cards[0].dealname } } : null;
}

/**
 * Résout la carte d'un meeting et la méthode qui l'a trouvée. claapDealId :
 * deal lié dans Claap, déjà vérifié par l'appelant.
 */
export async function resolveMeetingCard(args: {
  claapDealId: string | null;
  participantEmails: string[];
  recorderEmail: string;
  titleHint: string | null;
  meetingTitle: string | null;
  recordingId: string;
  /** Début du meeting (Claap), pour reconnaître le meeting annoncé et la r1_date. */
  meetingStartedAt?: string | null;
  /** Sans l'ancien résolveur (domaine, nom, IA) : revérifications répétées, sans appel IA. */
  exactOnly?: boolean;
}): Promise<CardMatch> {
  if (args.claapDealId) return { dealId: args.claapDealId, method: "claap_link", detail: {} };
  const testReplay = isTestRecording(args.recordingId);
  const external = externalEmailsOf(args.participantEmails, args.recorderEmail);
  try {
    const a = await matchByAnnouncement(external, args.meetingStartedAt ?? null, testReplay);
    if (a) return a;
  } catch (e) {
    console.warn("[deal-match] announcement stage failed:", e instanceof Error ? e.message : e);
  }
  try {
    const m = await matchByLeadOrContact(external, testReplay);
    if (m) return m;
  } catch (e) {
    console.warn("[deal-match] lead/contact stage failed:", e instanceof Error ? e.message : e);
  }
  try {
    const r = await matchByR1Date(internalEmailsOf(args.participantEmails, args.recorderEmail), args.meetingStartedAt ?? null, testReplay);
    if (r) return r;
  } catch (e) {
    console.warn("[deal-match] r1_date stage failed:", e instanceof Error ? e.message : e);
  }
  try {
    const c = await matchByCompany({ meetingTitle: args.meetingTitle, externalEmails: external }, testReplay);
    if (c) return c;
  } catch (e) {
    console.warn("[deal-match] company stage failed:", e instanceof Error ? e.message : e);
  }
  try {
    const h = await matchByMeetingHistory(external, args.recordingId, testReplay);
    if (h) return h;
  } catch (e) {
    console.warn("[deal-match] meeting history stage failed:", e instanceof Error ? e.message : e);
  }
  // Un rejeu de test ne passe jamais par l'ancien résolveur (il chercherait parmi les vrais deals).
  if (testReplay) return { dealId: null, method: null, detail: { testReplay: true } };
  if (args.exactOnly) return { dealId: null, method: null, detail: { exactOnly: true } };

  let method: MatchMethod | null = null;
  const dealId = await resolveDealFromParticipants(args.participantEmails, args.recorderEmail, args.titleHint, args.meetingTitle, (m) => {
    method = m as MatchMethod;
  });
  if (dealId) {
    // L'ancien résolveur cherche aussi par nom : il ne doit jamais rendre une carte TEST à un vrai meeting.
    const [found] = await readDealsLite([dealId]).catch(() => [] as DealLite[]);
    if (found && isTestDealName(found.dealname)) return { dealId: null, method: null, detail: { droppedTestCard: dealId } };
  }
  return { dealId, method: dealId ? method : null, detail: {} };
}

// ── Rapprochement sûr ───────────────────────────────────────────────────────

export interface SureMatchInput {
  dealId: string;
  method: string | null;
  externalEmails: string[];
  participants: { email?: string | null; attended?: boolean | null }[];
  /** "external" : un externe a parlé dans la transcription (écrit par run-analysis). */
  presenceVerdict: string | null;
  audience: string | null;
  meetingKind: string | null;
  meetingTitle?: string | null;
  testReplay?: boolean;
  /** La carte est-elle encore en R1 scheduled ? Inconnu = oui (prudent). */
  inR1?: boolean;
}

export type SureReason =
  | "uncertain_method"
  | "other_open_card"
  | "existing_client"
  | "not_a_sales_meeting"
  | "prospect_presence_unproven";

export const SURE_REASON_LABELS: Record<SureReason, string> = {
  uncertain_method: "nothing in the meeting names this card, it is only a guess",
  other_open_card: "another open card exists for this contact or company",
  existing_client: "the company is already a client",
  not_a_sales_meeting: "the meeting does not look like a sales meeting",
  prospect_presence_unproven: "nobody from the prospect was heard in the call",
};

export interface SureMatchResult {
  sure: boolean;
  reasons: SureReason[];
}

async function companyIdsOf(dealId: string, contactIds: string[]): Promise<string[]> {
  const [fromDeal, fromContacts] = await Promise.all([
    hubspotBatchAssociations("deals", "companies", [dealId]),
    contactIds.length ? hubspotBatchAssociations("contacts", "companies", contactIds) : Promise.resolve(new Map<string, string[]>()),
  ]);
  return [...new Set([...fromDeal.values(), ...fromContacts.values()].flat())];
}

async function isExistingClient(companyIds: string[]): Promise<boolean> {
  if (!companyIds.length) return false;
  const { data } = await db.from("clients").select("id").in("hubspot_company_id", companyIds).limit(1);
  if (data?.length) return true;
  for (const id of companyIds.slice(0, 5)) {
    const { data: acc } = await db.from("clients").select("id").contains("account_companies", [{ id }]).limit(1);
    if (acc?.length) return true;
  }
  const assoc = await hubspotBatchAssociations("companies", "deals", companyIds);
  const deals = await readDealsLite([...assoc.values()].flat());
  return deals.some((d) => d.wonFlag || d.dealstage === "closedwon" || isCustomerSuccessPipelineId(d.pipeline));
}

/**
 * Associer par défaut, ne demander que si on est vraiment perdu (décision
 * d'Arthur du 03/12/2026, remplace la règle stricte du 25/11). Pas sûr seulement :
 *  - carte devinée par l'IA seule (titre, résumé) ou sans méthode, sans que
 *    l'entreprise du call désigne la carte ;
 *  - plusieurs cartes ouvertes possibles, sans que le nom départage ;
 *  - compte déjà client, sans nom d'entreprise qui désigne la carte de vente ;
 *  - personne d'externe n'a parlé ;
 *  - carte en R1 scheduled et meeting qui n'est pas un meeting de vente (la
 *    carte passerait en Scoping à tort).
 */
export async function evaluateSureMatch(input: SureMatchInput): Promise<SureMatchResult> {
  if (input.method === "confirmed") return { sure: true, reasons: [] };
  const reasons: SureReason[] = [];
  // L'entreprise du call désigne cette carte, et elle seule : le nom suffit,
  // même si la carte avait été trouvée autrement.
  let sameCompany = input.method === "company_match";
  if (!sameCompany) {
    try {
      const m = await matchByCompany({ meetingTitle: input.meetingTitle ?? null, externalEmails: input.externalEmails }, input.testReplay === true);
      sameCompany = m?.dealId === input.dealId;
    } catch (e) {
      console.warn("[deal-match] company check failed:", e instanceof Error ? e.message : e);
    }
  }
  if (!sameCompany && (!input.method || !TRUSTED_METHODS.has(input.method))) reasons.push("uncertain_method");
  const salesMeeting = input.audience === "prospect" && !!input.meetingKind && SALES_MEETING_KINDS.has(input.meetingKind);
  if (input.inR1 !== false && !salesMeeting) reasons.push("not_a_sales_meeting");
  const present = input.participants.some((p) => p.attended === true) || input.presenceVerdict === "external";
  if (!present) reasons.push("prospect_presence_unproven");
  // Une personne a déjà choisi la carte (annonce validée, choix manuel).
  if (input.method === "meeting_announcement" || input.method === "manual_link") return { sure: reasons.length === 0, reasons };

  try {
    const contactIds = await contactIdsByEmails(input.externalEmails);
    const companyIds = await companyIdsOf(input.dealId, contactIds);
    if (!sameCompany) {
      // Contact présent sur la carte : seules SES autres cartes comptent, pas celles de ses collègues.
      const byContact = input.method === "participant_email" || input.method === "lead_manager";
      const [fromContacts, fromCompanies] = await Promise.all([
        contactIds.length ? hubspotBatchAssociations("contacts", "deals", contactIds) : Promise.resolve(new Map<string, string[]>()),
        !byContact && companyIds.length ? hubspotBatchAssociations("companies", "deals", companyIds) : Promise.resolve(new Map<string, string[]>()),
      ]);
      const others = [...new Set([...fromContacts.values(), ...fromCompanies.values()].flat())].filter((id) => id !== input.dealId);
      if ((await readDealsLite(others)).some(isOpenSalesMotion)) reasons.push("other_open_card");
    }
    // Meeting de vente avec l'entreprise qui donne son nom à la carte : on y va, client ou pas.
    if (!(sameCompany && salesMeeting) && (await isExistingClient(companyIds))) reasons.push("existing_client");
  } catch (e) {
    // HubSpot indisponible : on ne peut rien prouver, donc pas sûr.
    console.warn("[deal-match] sure-match context check failed:", e instanceof Error ? e.message : e);
    if (!reasons.includes("other_open_card")) reasons.push("other_open_card");
  }
  return { sure: reasons.length === 0, reasons };
}

// ── Carte client sûre (note après un call client, lib/sales-coach/call-publish.ts) ──

export type ClientCard = { sure: true; dealId: string } | { sure: false; reason: string };

/**
 * Un call client donne une note seulement si un externe était là (présence Claap
 * ou voix) et si l'entreprise du call est celle de la carte (contact, domaine
 * email, ou nom de la carte dans le titre). La note va sur la carte reliée si
 * c'est une carte client ouverte, sinon sur la seule carte client possible. Une
 * carte choisie par une personne n'a besoin que de la présence. Raisons en
 * anglais (affichées par get_call_updates).
 */
export async function evaluateClientCard(input: {
  dealId: string;
  method: string | null;
  participants: { email?: string | null; attended?: boolean | null }[];
  presenceVerdict?: string | null;
  meetingTitle?: string | null;
}): Promise<ClientCard> {
  const emails = input.participants.map((p) => (p.email ?? "").toLowerCase()).filter(Boolean);
  if (!input.participants.some((p) => p.attended === true) && input.presenceVerdict !== "external") return { sure: false, reason: "No external person proven present" };
  try {
    const [card] = await readDealsLite([input.dealId]);
    if (!card) return { sure: false, reason: "The card could not be read" };
    if (input.method === "manual_link" || input.method === "confirmed") return { sure: true, dealId: card.id };

    const dealCompanies = new Set([...(await hubspotBatchAssociations("deals", "companies", [card.id])).values()].flat());
    const contactIds = await contactIdsByEmails(emails);
    const callCompanies = [
      ...(contactIds.length ? [...(await hubspotBatchAssociations("contacts", "companies", contactIds)).values()].flat() : []),
      ...(await companyIdsByDomain(emails)),
    ];
    const shared = [...new Set(callCompanies)].filter((id) => dealCompanies.has(id));
    const byName = nameMatchStrength(card.dealname, { meetingTitle: input.meetingTitle ?? null, externalEmails: emails }) > 0;
    if (!shared.length && !byName) return { sure: false, reason: "The company of the call is not the company of the card" };

    const isOpenClient = (d: DealLite) => isCustomerSuccessPipelineId(d.pipeline) && !isClosedStage(d.dealstage);
    if (isOpenClient(card)) return { sure: true, dealId: card.id };
    const companies = shared.length ? shared : [...dealCompanies];
    const all = companies.length ? await readDealsLite([...(await hubspotBatchAssociations("companies", "deals", companies)).values()].flat()) : [];
    const openCs = all.filter(isOpenClient);
    if (openCs.length === 1) return { sure: true, dealId: openCs[0].id };
    if (openCs.length > 1) return { sure: false, reason: "The company has several open client cards" };
    if (card.wonFlag || card.dealstage === "closedwon") return { sure: true, dealId: card.id };
    return { sure: false, reason: "The company has no client card" };
  } catch (e) {
    console.warn("[deal-match] client card check failed:", e instanceof Error ? e.message : e);
    return { sure: false, reason: "HubSpot could not be read" };
  }
}

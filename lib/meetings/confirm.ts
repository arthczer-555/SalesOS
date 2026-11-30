// Décision sur une annonce : ✅ (créer la carte, ou confirmer que le meeting va
// sur la carte ouverte quand le bot doutait) ou ❌. Les personnes autorisées et
// les cartes ouvertes sont relues au moment de décider. Mode test : carte
// "TEST - " sur le contact de test, jamais d'écriture sur un vrai contact ni une
// vraie carte.

import { createCompany, hubspotAssociate, hubspotFetch } from "@/lib/hubspot";
import { findOrCreateHubspotContact } from "@/lib/hubspot-contacts";
import { loadCutoverState } from "@/lib/hubspot/cutover";
import { REFUSAL_LABELS, createProspectionDeal } from "@/lib/hubspot/deal-writes";
import { hubspotDealUrl } from "@/lib/hubspot/urls";
import { associateTaskToDeal, completeTask } from "@/lib/hubspot/task-writes";
import { TEST_FIXTURES, ensureTestFixture } from "@/lib/hubspot/test-fixtures";
import { linkLeadToDeal } from "@/lib/leads/link-deal";
import { attachDealToRecentRecordings } from "@/lib/sales-coach/attach-deal";
import { replyDecision } from "./decision";
import { buildProposal } from "./enrich";
import { meetingDateTimeIso, missingText, renderOutcome, renderProposal } from "./proposal";
import { memberBySlackId, type TeamMember } from "./roster";
import { patchAnnouncement, transitionStatus } from "./store";
import { replyInThread, updateBotMessage } from "./slack-io";
import { FINAL_STATUSES, OPEN_STATUSES, type AnnouncementRow, type AnnouncementStatus, type Proposal } from "./types";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface DecideContext {
  roster: TeamMember[];
  testUserSlackId: string | null;
  siteOrigin: string | null;
}

function splitName(full: string | null): { firstName: string | null; lastName: string | null } {
  const parts = (full ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { firstName: null, lastName: null };
  if (parts.length === 1) return { firstName: parts[0], lastName: null };
  return { firstName: parts.slice(0, -1).join(" "), lastName: parts[parts.length - 1] };
}

const posterName = (row: AnnouncementRow, roster: TeamMember[]) => memberBySlackId(roster, row.posted_by_slack_id)?.name ?? null;

/** États qu'une relecture peut faire évoluer (rien après une décision). */
const REFRESHABLE: readonly AnnouncementStatus[] = ["proposed", "awaiting_info", "existing_card", "failed"];

/**
 * Relit la proposition (cartes ouvertes, lead, owner) et met le message du bot
 * à jour. Une carte apparue entre-temps (créée à la main dans HubSpot) clôt la
 * proposition : lien sûr si elle est sur le contact, question si le bot doute.
 * "new card" dans le fil repasse en proposition.
 */
export async function refreshProposal(row: AnnouncementRow, ctx: DecideContext): Promise<{ row: AnnouncementRow; proposal: Proposal }> {
  if (!row.extraction) throw new Error("announcement not analyzed yet");
  const proposal = await buildProposal(row, row.extraction, { roster: ctx.roster, testMode: row.mode === "test", testUserSlackId: ctx.testUserSlackId });
  const decision = replyDecision(row.extraction, proposal);
  const patch: Partial<AnnouncementRow> = {
    proposal,
    proposal_version: proposal.version,
    meeting_date: proposal.meetingDate,
    owner_user_id: proposal.owner?.userId ?? null,
    owner_hubspot_id: proposal.owner?.hubspotOwnerId ?? null,
    hubspot_company_id: proposal.company.hubspotCompanyId,
    lead_id: proposal.lead?.id ?? null,
  };
  if (REFRESHABLE.includes(row.status)) {
    if (decision.kind === "no_card") {
      if (row.status === "existing_card") patch.status = "proposed";
    } else if (decision.kind === "doubt") {
      patch.status = "existing_card";
    } else if (decision.kind === "silent" && decision.reason === "open_card" && proposal.existingCard) {
      patch.status = decision.status;
      if (decision.status === "linked") Object.assign(patch, { hubspot_deal_id: proposal.existingCard.id, deal_link_origin: "linked", decided_at: new Date().toISOString() });
    }
  }
  await patchAnnouncement(row.id, patch);
  const next = { ...row, ...patch } as AnnouncementRow;
  if (next.bot_message_ts && (!FINAL_STATUSES.has(next.status) || patch.status === "linked")) await updateBotMessage(next, renderProposal(next, proposal, posterName(next, ctx.roster)));
  return { row: next, proposal };
}

/**
 * ✅ ou ❌ d'une personne. Renvoie un résumé pour le journal des événements.
 * Une personne non autorisée est ignorée sans message (les ✅ de félicitations
 * sont courants dans ce canal).
 */
export async function decide(row: AnnouncementRow, answer: "yes" | "no", actorSlackId: string, ctx: DecideContext): Promise<string> {
  if (FINAL_STATUSES.has(row.status)) return `ignored: already ${row.status}`;
  if (!row.extraction || !row.proposal) return "ignored: not analyzed yet";

  if (!row.proposal.allowedSlackUserIds.includes(actorSlackId)) return `ignored: ${actorSlackId} is not allowed to decide`;

  if (answer === "no") {
    const done = await transitionStatus(row.id, [...OPEN_STATUSES, "existing_card"], "skipped", { decided_by: actorSlackId, decided_at: new Date().toISOString() });
    if (!done) return "ignored: not open";
    await updateBotMessage(done, renderOutcome(row.proposal, { kind: "skipped", actor: actorSlackId }));
    return "skipped";
  }

  // Relecture au moment de décider : une carte a pu être créée à la main entre-temps.
  const { row: fresh, proposal } = await refreshProposal(row, ctx);
  if (!proposal.allowedSlackUserIds.includes(actorSlackId)) return `ignored: ${actorSlackId} is not allowed to decide`;
  if (proposal.duplicateOf) {
    await transitionStatus(fresh.id, OPEN_STATUSES, "duplicate", { decided_by: actorSlackId, decided_at: new Date().toISOString() });
    return "duplicate";
  }
  if (proposal.action === "none") {
    await replyInThread(fresh, "No card for this meeting. Reply \"create a card\" if it is a sales opportunity.");
    return "refused: no card proposed";
  }
  if (proposal.action === "link") {
    // Carte ouverte : le ✅ confirme que le meeting va sur elle (réponse à la question du bot).
    const card = proposal.existingCard;
    if (!card) return "ignored: no open card";
    const done = await transitionStatus(fresh.id, ["existing_card", ...OPEN_STATUSES], "linked", {
      hubspot_deal_id: card.id,
      deal_link_origin: "linked",
      decided_by: actorSlackId,
      decided_at: new Date().toISOString(),
    });
    if (!done) return fresh.status === "linked" ? "linked: card already open" : "ignored: not open";
    await updateBotMessage(done, renderOutcome(proposal, { kind: "linked", dealId: card.id, dealName: card.name, actor: actorSlackId, test: fresh.mode === "test" }));
    return `linked ${card.id}`;
  }
  if (proposal.missing.length) {
    await patchAnnouncement(fresh.id, { status: "awaiting_info", confirm_intent_by: actorSlackId, confirm_intent_at: new Date().toISOString() });
    await replyInThread(fresh, `Got your ✅. Missing: ${missingText(proposal.missing)}. Reply here with it and I'll create the card.`);
    return `awaiting_info: ${proposal.missing.join(", ")}`;
  }

  const claimed = await transitionStatus(fresh.id, OPEN_STATUSES, "creating", { decided_by: actorSlackId, decided_at: new Date().toISOString(), error: null });
  if (!claimed) return "ignored: already being processed";

  try {
    const result = fresh.mode === "test" ? await executeTest(claimed, proposal, actorSlackId, ctx) : await executeLive(claimed, proposal, actorSlackId, ctx);
    return result;
  } catch (e) {
    const reason = errMsg(e);
    await patchAnnouncement(claimed.id, { status: "failed", error: reason.slice(0, 500) });
    console.error(`[meetings/${claimed.id}] creation failed:`, reason);
    await updateBotMessage(claimed, renderOutcome(proposal, { kind: "failed", reason }));
    return `failed: ${reason}`;
  }
}

/** Mode test : rien n'est écrit sur le vrai prospect ni sur une vraie carte. */
async function executeTest(row: AnnouncementRow, p: Proposal, actor: string, ctx: DecideContext): Promise<string> {
  const tester = memberBySlackId(ctx.roster, ctx.testUserSlackId);
  if (!tester?.hubspotOwnerId) throw new Error("your user has no HubSpot owner in CoachelloHQ: the TEST card is assigned to you");
  const fixture = await ensureTestFixture("a", tester.hubspotOwnerId, actor, "meeting_announcement");
  const created = await createProspectionDeal({
    dealName: p.cardName,
    ownerId: tester.hubspotOwnerId,
    origin: p.origin as string,
    offerTypes: p.offerTypes,
    referringPartner: p.referringPartner,
    saleType: p.saleType,
    contactId: fixture.contactId,
    companyId: fixture.companyId,
    r1Date: meetingDateTimeIso(p.meetingDate, p.meetingTime),
    bookedBy: tester.hubspotOwnerId,
    isTest: true,
    triggeredBy: "meeting_announcement",
    actor,
    dedupeKey: `create_deal:announcement:${row.id}`,
  });
  if (!created.ok) throw new Error(`${REFUSAL_LABELS[created.reason]}${created.detail ? ` (${created.detail})` : ""}`);
  // Le rejeu Claap de test (rec_test_) porte l'email du contact de test.
  await patchAnnouncement(row.id, {
    status: "created",
    deal_link_origin: "created",
    hubspot_deal_id: created.dealId,
    contact_emails: [TEST_FIXTURES.a.email],
    hubspot_contact_ids: [fixture.contactId],
    hubspot_company_id: fixture.companyId,
    owner_hubspot_id: tester.hubspotOwnerId,
    owner_user_id: tester.userId,
  });
  await attachDealToRecentRecordings({ dealId: created.dealId, emails: [TEST_FIXTURES.a.email], testMode: true, detail: { announcementId: row.id }, siteOrigin: ctx.siteOrigin }).catch(() => null);
  await updateBotMessage(row, renderOutcome(p, { kind: "created", dealId: created.dealId, dealName: created.dealName, actor, ownerName: tester.name, test: true }));
  const url = hubspotDealUrl(created.dealId);
  await replyInThread(row, `<@${actor}> TEST card ready: ${url ? `<${url}|${created.dealName}>` : created.dealName}. In live mode, the owner is tagged here.`);
  return `test: created ${created.dealId}`;
}

async function findOrCreateContact(c: Proposal["contacts"][number], p: Proposal, lifecycle: "lead" | null): Promise<string | null> {
  if (c.hubspotContactId) return c.hubspotContactId;
  if (!c.email) return null;
  const { firstName, lastName } = splitName(c.name);
  const res = await findOrCreateHubspotContact({
    email: c.email,
    firstName,
    lastName,
    jobTitle: c.title,
    company: p.company.name,
    ownerId: p.owner?.hubspotOwnerId ?? null,
    companyId: p.company.hubspotCompanyId,
    lifecyclestage: lifecycle,
  });
  return res.id;
}

async function executeLive(row: AnnouncementRow, p: Proposal, actor: string, ctx: DecideContext): Promise<string> {
  const settings = await loadCutoverState();
  const lifecycle = settings.values.contact_lifecycle_write === "legacy" ? "lead" : null;
  const ownerId = p.owner?.hubspotOwnerId as string;
  const warnings: string[] = [];

  // Contacts (le premier porte la carte, les autres y sont associés ensuite).
  const contactIds: string[] = [];
  for (const c of p.contacts) {
    try {
      const id = await findOrCreateContact(c, p, lifecycle);
      if (id) contactIds.push(id);
    } catch (e) {
      if (c === p.contacts[0] && p.action === "create") throw new Error(`HubSpot contact: ${errMsg(e)}`);
      warnings.push(`Contact ${c.email ?? c.name}: ${errMsg(e)}`);
    }
  }

  // Une carte ouverte n'arrive jamais ici (decide() la signale et s'arrête) : on crée toujours.
  const via = "created" as const;
  let dealId: string;
  let dealName: string;
  {
    // Société : celle trouvée, sinon créée (son owner = celui de la carte).
    let companyId = p.company.hubspotCompanyId;
    if (!companyId && p.company.name) {
      companyId = await createCompany(p.company.name, p.company.domain);
      await hubspotFetch(`/crm/v3/objects/companies/${companyId}`, "PATCH", { properties: { hubspot_owner_id: ownerId } }).catch(() => null);
      if (contactIds[0]) await hubspotAssociate("contacts", contactIds[0], "companies", companyId).catch(() => null);
    }
    const created = await createProspectionDeal({
      dealName: p.cardName,
      ownerId,
      origin: p.origin as string,
      offerTypes: p.offerTypes,
      referringPartner: p.referringPartner,
      saleType: p.saleType,
      contactId: contactIds[0] ?? null,
      companyId,
      r1Date: meetingDateTimeIso(p.meetingDate, p.meetingTime),
      // Qui a pris le rendez-vous : l'auteur de l'annonce, sinon l'owner de la carte.
      bookedBy: memberBySlackId(ctx.roster, row.posted_by_slack_id)?.hubspotOwnerId ?? ownerId,
      isTest: false,
      triggeredBy: "meeting_announcement",
      actor,
      dedupeKey: `create_deal:announcement:${row.id}`,
    });
    if (!created.ok) throw new Error(`${REFUSAL_LABELS[created.reason]}${created.detail ? ` (${created.detail})` : ""}`);
    dealId = created.dealId;
    dealName = created.dealName;
    // Enregistré tout de suite : la suite (lead, tâche, Claap) peut échouer sans perdre la carte.
    await patchAnnouncement(row.id, { hubspot_deal_id: dealId, hubspot_company_id: companyId });
    for (const id of contactIds.slice(1)) await hubspotAssociate("deals", dealId, "contacts", id).catch((e) => warnings.push(`Association: ${errMsg(e)}`));
  }

  const emails = p.contacts.map((c) => c.email).filter((e): e is string => !!e);
  await patchAnnouncement(row.id, {
    status: via,
    deal_link_origin: via,
    hubspot_deal_id: dealId,
    contact_emails: emails,
    hubspot_contact_ids: contactIds,
  });

  // Lead d'origine : relié à la carte, sa tâche d'appel close (l'appel a mené au meeting).
  if (p.lead) {
    const linked = await linkLeadToDeal({ leadId: p.lead.id, dealId, dealName, ownerHubspotId: ownerId, ownerName: p.owner?.name ?? null, via });
    if (!linked.ok) warnings.push(`Lead not linked: ${linked.error}`);
    if (p.lead.taskId) {
      await associateTaskToDeal(p.lead.taskId, dealId).catch(() => null);
      const done = await completeTask(p.lead.taskId, { triggeredBy: "meeting_announcement", actor, isTest: false, leadId: p.lead.id });
      if (!done.ok) warnings.push(`Call task not completed: ${done.reason}`);
    }
  }

  // Enregistrements Claap déjà là (annonce tardive) : rattachés à la carte.
  const attach = await attachDealToRecentRecordings({ dealId, emails, testMode: false, detail: { announcementId: row.id }, siteOrigin: ctx.siteOrigin }).catch((e) => ({ attached: [], errors: [errMsg(e)] }));
  warnings.push(...attach.errors);

  await updateBotMessage(row, renderOutcome(p, { kind: "created", dealId, dealName, actor, ownerName: p.owner?.name ?? null, test: false }));
  const url = hubspotDealUrl(dealId);
  const ownerTag = p.owner?.slackUserId ? `<@${p.owner.slackUserId}>` : p.owner?.name ?? "";
  await replyInThread(row, `${ownerTag} your card is ready: ${url ? `<${url}|${dealName}>` : dealName} (Prospection › R1 scheduled).`);
  if (warnings.length) console.warn(`[meetings/${row.id}] ${via} with warnings:`, warnings.join(" | "));
  return `${via} ${dealId}${warnings.length ? ` (${warnings.length} warning(s))` : ""}`;
}

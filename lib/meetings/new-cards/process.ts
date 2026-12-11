// Cartes créées à la main dans HubSpot (bonne pratique du 2026-11-30). Le
// webhook deal.creation les met en file (hubspot_deal_posts) ; ici, sous bail :
// lecture HubSpot, filtres, message dans #1y-new-meetings (ou dans le DM de la
// personne qui teste), puis boucle fermée : annonce #1y en attente close, lead
// inbound relié, tâche d'appel close et enregistrements Claap rattachés (ces
// deux écritures seulement en mode "on").
// Seule une carte créée en R1 scheduled est annoncée (décision d'Arthur du
// 2026-12-11) : une carte créée dans une autre étape (Scoping...) ferme la
// boucle sans rien poster.

import { db } from "@/lib/db";
import { loadCutoverState } from "@/lib/hubspot/cutover";
import { PIPELINE_IDS, STAGE_IDS, getStageLabels, isR1ScheduledStage, isTestDealName } from "@/lib/hubspot/pipeline-model";
import { associateTaskToDeal, completeTask } from "@/lib/hubspot/task-writes";
import { listWrites } from "@/lib/hubspot/write-log";
import { linkLeadToDeal } from "@/lib/leads/link-deal";
import { attachDealToRecentRecordings } from "@/lib/sales-coach/attach-deal";
import { postMessage } from "@/lib/slack/api";
import { MEETINGS_CHANNEL_ID, testUserSlackId } from "../config";
import { renderOutcome } from "../proposal";
import { loadRoster, memberByOwnerId, type TeamMember } from "../roster";
import { openDmChannel, updateBotMessage } from "../slack-io";
import { transitionStatus } from "../store";
import type { AnnouncementRow, AnnouncementStatus } from "../types";
import { hubspotUserLabel, ownersDirectory, readNewDeals, type NewDeal, type OwnersDirectory } from "./read";
import { missingDealFields, renderBulkAlert, renderDealPost } from "./render";
import { claimDealPosts, patchDealPost, type DealPostRow, type DealPostSkipReason } from "./store";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export type DealPostMode = "off" | "test" | "on";

/** Au-delà, c'est une création en masse (import, migration) : rien n'est posté. */
const BULK_THRESHOLD = 8;
const MAX_ATTEMPTS = 3;
const LEAD_WINDOW_MS = 120 * 86_400_000;
const ANNOUNCEMENT_WINDOW_MS = 30 * 86_400_000;
/** Annonces #1y qu'une carte créée à la main peut clore. */
const CLOSABLE: AnnouncementStatus[] = ["proposed", "awaiting_info", "failed", "existing_card"];

/** Réglage deal_created_post. Illisible = off (échec fermé : rien n'est posté). */
export async function dealPostMode(): Promise<DealPostMode> {
  try {
    return (await loadCutoverState()).values.deal_created_post;
  } catch (e) {
    console.warn("[new-cards] settings unreadable, posts off:", errMsg(e));
    return "off";
  }
}

/** Carte de test ou de démo (TEST..., TEST2..., DEMO...) : jamais dans #1y, toujours dans le DM de la personne qui teste. */
export function isTestCardName(name: string | null | undefined): boolean {
  return isTestDealName(name) || /^\s*(?:test\d*|demo)\b/i.test(name ?? "");
}

/** Pourquoi une carte n'est pas annoncée (null = elle l'est). */
export async function skipReasonOf(deal: NewDeal | undefined): Promise<DealPostSkipReason | null> {
  if (!deal) return "deleted";
  if (deal.pipeline !== PIPELINE_IDS.prospection) return "not_prospection";
  // Créée par CoachelloHQ (✅ dans #1y) : le fil de l'annonce l'a déjà dit.
  const writes = await listWrites({ action: "create_deal", objectId: deal.id, limit: 1 }).catch(() => []);
  if (writes.some((w) => w.status === "done")) return "created_by_coachellohq";
  // Workflow, intégration sans utilisateur, import : pas une carte créée par un commercial.
  if (!deal.createdByUserId || (deal.objectSource ?? "").toUpperCase() === "IMPORT") return "not_created_by_a_person";
  return null;
}

/**
 * Carte retenue mais pas annoncée : créée hors de R1 scheduled (Scoping après
 * un premier échange, par exemple). Rien dans #1y, la boucle est quand même
 * fermée (null = elle est annoncée). Étape lue au traitement, quelques
 * secondes après la création.
 */
export function silentReasonOf(deal: NewDeal): DealPostSkipReason | null {
  return isR1ScheduledStage(deal.stage) ? null : "not_r1_scheduled";
}

interface People {
  roster: TeamMember[];
  owners: OwnersDirectory | null;
}

async function loadPeople(): Promise<People> {
  const [roster, owners] = await Promise.all([loadRoster(), ownersDirectory().catch((e) => (console.warn("[new-cards] owners unreadable:", errMsg(e)), null))]);
  return { roster, owners };
}

const ownerName = (ownerId: string | null, people: People): string | null =>
  ownerId ? memberByOwnerId(people.roster, ownerId)?.name ?? people.owners?.byOwner.get(ownerId)?.name ?? null : null;

interface Creator {
  name: string | null;
  ownerId: string | null;
  slackId: string | null;
}

/**
 * Le créateur est un user HubSpot : retrouvé par l'annuaire des owners, puis
 * dans l'équipe (mention Slack). Sinon l'API users (compte de service d'un
 * connecteur : la personne pour qui il agit, "Gaelle Lillaz (via ...)").
 */
async function creatorOf(deal: NewDeal, people: People): Promise<Creator> {
  const userId = deal.createdByUserId;
  if (!userId) return { name: null, ownerId: null, slackId: null };
  const memberOf = (o: { ownerId: string; email: string | null } | null) =>
    o ? memberByOwnerId(people.roster, o.ownerId) ?? people.roster.find((m) => !!m.email && !!o.email && m.email.toLowerCase() === o.email) ?? null : null;
  const owner = people.owners?.byUser.get(userId) ?? null;
  if (owner) {
    const member = memberOf(owner);
    return { name: member?.name ?? owner.name, ownerId: owner.ownerId, slackId: member?.slackUserId ?? null };
  }
  const label = await hubspotUserLabel(userId);
  const actingFor = label.actingForUserId ? people.owners?.byUser.get(label.actingForUserId) ?? null : null;
  const member = memberOf(actingFor) ?? (label.email ? people.roster.find((m) => m.email?.toLowerCase() === label.email) ?? null : null);
  return { name: label.name ?? member?.name ?? null, ownerId: actingFor?.ownerId ?? null, slackId: member?.slackUserId ?? null };
}

async function destinationOf(testCard: boolean, mode: DealPostMode): Promise<{ channel: string | null; banner: "preview" | "test_card" | null }> {
  if (testCard || mode === "test") {
    const tester = await testUserSlackId();
    return { channel: tester ? await openDmChannel(tester) : null, banner: testCard ? "test_card" : "preview" };
  }
  return { channel: MEETINGS_CHANNEL_ID, banner: null };
}

function snapshot(deal: NewDeal): Partial<DealPostRow> {
  return {
    deal_name: deal.name || null,
    pipeline: deal.pipeline,
    stage: deal.stage,
    created_by_user_id: deal.createdByUserId,
    owner_id: deal.ownerId,
    booked_by: deal.bookedBy,
    contact_ids: deal.contacts.map((c) => c.id),
    contact_emails: deal.contacts.map((c) => c.email).filter((e): e is string => !!e),
    company_id: deal.company?.id ?? null,
    r1_date: deal.r1Date,
    origin: deal.origin,
    sale_type: deal.saleType,
  };
}

/**
 * Annonces #1y en attente pour ce contact (email) ou cette société, des 30
 * derniers jours : la carte créée à la main les clôt (statut linked, message
 * du bot remplacé). Une carte de test ne clôt que des annonces de test.
 */
async function closeMatchingAnnouncements(deal: NewDeal, testCard: boolean, creator: Creator): Promise<string | null> {
  const emails = deal.contacts.map((c) => c.email).filter((e): e is string => !!e);
  const companyId = deal.company?.id ?? null;
  if (!emails.length && !companyId) return null;
  let q = db
    .from("meeting_announcements")
    .select("*")
    .in("status", CLOSABLE)
    .gte("created_at", new Date(Date.now() - ANNOUNCEMENT_WINDOW_MS).toISOString())
    .order("created_at", { ascending: true })
    .limit(10);
  if (testCard) q = q.eq("mode", "test");
  if (emails.length && companyId) q = q.or(`contact_emails.ov.{${emails.join(",")}},hubspot_company_id.eq.${companyId}`);
  else if (emails.length) q = q.overlaps("contact_emails", emails);
  else q = q.eq("hubspot_company_id", companyId as string);
  const { data, error } = await q;
  if (error) throw new Error(`meeting_announcements read failed: ${error.message}`);

  let first: string | null = null;
  for (const row of (data ?? []) as AnnouncementRow[]) {
    const done = await transitionStatus(row.id, CLOSABLE, "linked", {
      hubspot_deal_id: deal.id,
      deal_link_origin: "hubspot",
      decided_by: creator.slackId,
      decided_at: new Date().toISOString(),
      contact_emails: [...new Set([...(row.contact_emails ?? []), ...emails])],
      hubspot_contact_ids: [...new Set([...(row.hubspot_contact_ids ?? []), ...deal.contacts.map((c) => c.id)])],
      hubspot_company_id: row.hubspot_company_id ?? companyId,
    });
    if (!done) continue;
    first = first ?? row.id;
    if (done.bot_message_ts) {
      await updateBotMessage(done, renderOutcome(done.proposal, { kind: "created_in_hubspot", dealId: deal.id, dealName: deal.name || deal.id, creatorName: creator.name, test: testCard }));
    }
  }
  return first;
}

/** Lead inbound validé de ce contact, encore sans carte : relié à la carte (base CoachelloHQ). */
async function linkLead(deal: NewDeal, owner: string | null): Promise<{ leadId: string | null; taskId: string | null }> {
  const contactIds = deal.contacts.map((c) => c.id);
  if (!contactIds.length) return { leadId: null, taskId: null };
  const { data, error } = await db
    .from("leads")
    .select("id, hubspot_task_id")
    .in("hubspot_contact_id", contactIds)
    .eq("validation_status", "validated")
    .is("hubspot_deal_id", null)
    .gte("validated_at", new Date(Date.now() - LEAD_WINDOW_MS).toISOString())
    .order("validated_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(`leads read failed: ${error.message}`);
  const lead = ((data ?? [])[0] as { id: string; hubspot_task_id: string | null } | undefined) ?? null;
  if (!lead) return { leadId: null, taskId: null };
  const linked = await linkLeadToDeal({
    leadId: lead.id,
    dealId: deal.id,
    dealName: deal.name || deal.id,
    ownerHubspotId: deal.ownerId,
    ownerName: owner,
    via: deal.stage === STAGE_IDS.r1Scheduled ? "created" : "linked",
  });
  if (!linked.ok) throw new Error(`lead not linked: ${linked.error}`);
  return { leadId: lead.id, taskId: lead.hubspot_task_id };
}

async function failOrRetry(row: DealPostRow, error: string): Promise<void> {
  const attempts = (row.attempts ?? 0) + 1;
  await patchDealPost(row.deal_id, { status: attempts >= MAX_ATTEMPTS ? "failed" : "pending", attempts, lease_until: null, error: error.slice(0, 500) });
}

type StageLabels = { stages: Record<string, string>; pipelines: Record<string, string> };

/** Message d'une carte (sans rien poster) : sert au traitement et au banc de test. */
async function renderFor(deal: NewDeal, mode: DealPostMode, people: People, labels: StageLabels) {
  const testCard = isTestCardName(deal.name);
  const creator = await creatorOf(deal, people);
  const owner = ownerName(deal.ownerId, people);
  const missing = missingDealFields(deal);
  const banner: "preview" | "test_card" | null = testCard ? "test_card" : mode === "test" ? "preview" : null;
  const text = renderDealPost({
    deal,
    creatorName: creator.name,
    creatorSlackId: banner ? null : creator.slackId,
    ownerName: owner,
    bookedByName: ownerName(deal.bookedBy, people),
    pipelineLabel: labels.pipelines[deal.pipeline] ?? null,
    stageLabel: labels.stages[deal.stage] ?? null,
    missing,
    banner,
  });
  return { testCard, creator, owner, missing, text };
}

interface LoopResult {
  announcementId: string | null;
  leadId: string | null;
  taskCompleted: boolean;
  errors: string[];
}

/**
 * Boucle fermée d'une carte créée à la main, annoncée ou non : annonce #1y en
 * attente close, lead inbound relié, et en "on" seulement tâche d'appel close
 * et enregistrements Claap rattachés. Les erreurs sont rendues, jamais levées.
 */
async function closeLoop(deal: NewDeal, mode: DealPostMode, testCard: boolean, creator: Creator, owner: string | null, siteOrigin: string | null): Promise<LoopResult> {
  const errors: string[] = [];
  let announcementId: string | null = null;
  let leadId: string | null = null;
  let taskCompleted = false;
  try {
    announcementId = await closeMatchingAnnouncements(deal, testCard, creator);
  } catch (e) {
    errors.push(`announcement: ${errMsg(e)}`);
  }
  if (!testCard) {
    try {
      const lead = await linkLead(deal, owner);
      leadId = lead.leadId;
      // L'appel a mené au meeting : la tâche est close. Écriture HubSpot, seulement en "on".
      if (mode === "on" && lead.taskId) {
        await associateTaskToDeal(lead.taskId, deal.id).catch(() => null);
        const done = await completeTask(lead.taskId, { triggeredBy: "hubspot_deal_created", actor: creator.name ?? "hubspot", isTest: false, leadId: lead.leadId });
        taskCompleted = done.ok;
        if (!done.ok) errors.push(`call task: ${done.reason}${done.detail ? ` (${done.detail})` : ""}`);
      }
    } catch (e) {
      errors.push(`lead: ${errMsg(e)}`);
    }
    // Carte créée après le R1 : les enregistrements Claap déjà là y sont rattachés (seulement en "on").
    if (mode === "on") {
      const emails = deal.contacts.map((c) => c.email).filter((e): e is string => !!e);
      const attach = await attachDealToRecentRecordings({ dealId: deal.id, emails, testMode: false, detail: { source: "hubspot_deal_created" }, siteOrigin }).catch((e) => ({ attached: [], errors: [errMsg(e)] }));
      errors.push(...attach.errors);
    }
  }
  return { announcementId, leadId, taskCompleted, errors };
}

const loopFields = (loop: LoopResult): Partial<DealPostRow> => ({
  announcement_id: loop.announcementId,
  lead_id: loop.leadId,
  task_completed: loop.taskCompleted,
  error: loop.errors.length ? loop.errors.join(" | ").slice(0, 500) : null,
});

async function postOne(row: DealPostRow, deal: NewDeal, mode: DealPostMode, people: People, labels: StageLabels, siteOrigin: string | null): Promise<void> {
  const { testCard, creator, owner, missing, text } = await renderFor(deal, mode, people, labels);
  // Déjà posté lors d'un essai précédent (plantage juste après l'envoi) : pas de second message.
  if (!row.posted_ts) {
    const dest = await destinationOf(testCard, mode);
    if (!dest.channel) throw new Error("no Slack destination (DM of the test user unavailable)");
    const posted = await postMessage({ channel: dest.channel, text });
    await patchDealPost(deal.id, { posted_channel: dest.channel, posted_ts: posted.ts });
  }

  const loop = await closeLoop(deal, mode, testCard, creator, owner, siteOrigin);
  await patchDealPost(deal.id, {
    ...snapshot(deal),
    status: "posted",
    lease_until: null,
    mode,
    is_test: testCard,
    created_by_owner_id: creator.ownerId,
    created_by_name: creator.name,
    missing,
    ...loopFields(loop),
  });
  if (loop.errors.length) console.warn(`[new-cards] ${deal.id} posted with warnings:`, loop.errors.join(" | "));
}

/** Carte créée hors de R1 scheduled : boucle fermée, rien dans #1y ni dans le DM de test. */
async function closeLoopSilently(deal: NewDeal, reason: DealPostSkipReason, mode: DealPostMode, people: People, siteOrigin: string | null): Promise<void> {
  const testCard = isTestCardName(deal.name);
  const creator = await creatorOf(deal, people);
  const loop = await closeLoop(deal, mode, testCard, creator, ownerName(deal.ownerId, people), siteOrigin);
  await patchDealPost(deal.id, {
    ...snapshot(deal),
    status: "skipped",
    skip_reason: reason,
    lease_until: null,
    mode,
    is_test: testCard,
    created_by_owner_id: creator.ownerId,
    created_by_name: creator.name,
    ...loopFields(loop),
  });
  if (loop.errors.length) console.warn(`[new-cards] ${deal.id} (not posted, ${reason}) loop warnings:`, loop.errors.join(" | "));
}

export interface DrainResult {
  claimed: number;
  posted: number;
  skipped: number;
  failed: number;
  bulk: boolean;
}

/** Traite les cartes en file. Appelé par deal-created-background (et en local par le webhook). */
export async function drainDealPosts(opts: { siteOrigin: string | null }): Promise<DrainResult> {
  const out: DrainResult = { claimed: 0, posted: 0, skipped: 0, failed: 0, bulk: false };
  const rows = await claimDealPosts();
  out.claimed = rows.length;
  if (!rows.length) return out;

  const mode = await dealPostMode();
  if (mode === "off") {
    for (const r of rows) await patchDealPost(r.deal_id, { status: "skipped", skip_reason: "setting_off", lease_until: null });
    out.skipped = rows.length;
    return out;
  }

  let deals: Map<string, NewDeal>;
  try {
    deals = await readNewDeals(rows.map((r) => r.deal_id));
  } catch (e) {
    for (const r of rows) await failOrRetry(r, `HubSpot read: ${errMsg(e)}`);
    out.failed = rows.length;
    return out;
  }

  const eligible: { row: DealPostRow; deal: NewDeal }[] = [];
  for (const row of rows) {
    const deal = deals.get(row.deal_id);
    const reason = await skipReasonOf(deal);
    if (reason) {
      await patchDealPost(row.deal_id, { ...(deal ? snapshot(deal) : {}), status: "skipped", skip_reason: reason, lease_until: null });
      out.skipped++;
    } else if (deal) {
      eligible.push({ row, deal });
    }
  }
  if (!eligible.length) return out;

  const people = await loadPeople();
  if (eligible.length > BULK_THRESHOLD) {
    const items = await Promise.all(eligible.map(async (e) => ({ deal: e.deal, creatorName: (await creatorOf(e.deal, people)).name })));
    const tester = await testUserSlackId();
    const dm = tester ? await openDmChannel(tester) : null;
    if (dm) await postMessage({ channel: dm, text: renderBulkAlert(items) }).catch((e) => console.error("[new-cards] bulk alert failed:", errMsg(e)));
    for (const e of eligible) await patchDealPost(e.deal.id, { ...snapshot(e.deal), status: "skipped", skip_reason: "bulk", lease_until: null });
    out.skipped += eligible.length;
    out.bulk = true;
    return out;
  }

  const labels = await getStageLabels().catch((): StageLabels => ({ stages: {}, pipelines: {} }));
  for (const { row, deal } of eligible) {
    try {
      const silent = silentReasonOf(deal);
      if (silent) {
        await closeLoopSilently(deal, silent, mode, people, opts.siteOrigin);
        out.skipped++;
      } else {
        await postOne(row, deal, mode, people, labels, opts.siteOrigin);
        out.posted++;
      }
    } catch (e) {
      console.error(`[new-cards] ${deal.id} failed:`, errMsg(e));
      await failOrRetry(row, errMsg(e));
      out.failed++;
    }
  }
  return out;
}

/** Banc de test : ce que le traitement ferait d'une carte, sans rien poster ni écrire. */
export async function previewDealPost(dealId: string, mode: DealPostMode = "on"): Promise<{ skipReason: DealPostSkipReason | null; text: string | null; deal: NewDeal | null }> {
  const deal = (await readNewDeals([dealId])).get(dealId) ?? null;
  const skipReason = (await skipReasonOf(deal ?? undefined)) ?? (deal ? silentReasonOf(deal) : null);
  if (!deal) return { skipReason, text: null, deal: null };
  const people = await loadPeople();
  const labels = await getStageLabels().catch((): StageLabels => ({ stages: {}, pipelines: {} }));
  const { text } = await renderFor(deal, mode, people, labels);
  return { skipReason, text, deal };
}

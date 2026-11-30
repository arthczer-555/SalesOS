import { NextRequest, NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  fetchDealContext,
  hubspotAssociate,
  hubspotFetch,
  hubspotSearchAll,
  type DealSnapshot,
} from "@/lib/hubspot";
import { isAfterCutoverDate, loadCutoverState } from "@/lib/hubspot/cutover";
import { PIPELINE_IDS, getStageLabels } from "@/lib/hubspot/pipeline-model";

// Étape d'entrée de l'ancien chemin (Sales Pipeline / Discovery Meeting scheduled).
const LEGACY_DISCOVERY_STAGE_ID = "174474867";
import {
  finalizeLeadAsTest,
  finalizeLeadContactTask,
  finalizeLeadContactTaskAsTest,
  finalizeLeadProspection,
  type FinalizeInput,
  type FinalizeResult,
} from "@/lib/leads/finalize";
import { isDealOrigin, isOfferType, originNeedsPartner, type OfferType, DEFAULT_SALE_TYPE, isSaleType } from "@/lib/leads/origin";
import { loadLeadOwner } from "@/lib/leads/owner";
import { syncProposalAfterWebDecision } from "@/lib/leads/slack-flow/web";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

interface FinalizeBody {
  userId?: string;        // app user UUID picked in the modal
  ownerId?: string;       // legacy: HubSpot owner id (still accepted)
  companyName?: string;
  contactName?: string;
  contactEmail?: string;
  dealName?: string;
  /** Canal marketing ("How did you hear about us"), gardé dans lead_analyses.extracted_source. */
  source?: string | null;
  /** Propriété HubSpot `origin` (Source), une des valeurs de lib/leads/origin.ts. */
  origin?: string | null;
  offerTypes?: string[];
  referringPartner?: string | null;
  saleType?: string | null;
  /** Test sur le contact de test (carte en mode prospection, tâche sinon) : le lead n'est pas consommé. */
  asTest?: boolean;
  /** "link" : rattacher la carte déjà trouvée au lieu d'en créer une (nouveau chemin). */
  dealAction?: "create" | "link";
}

interface SlackMember {
  id: string;
  deleted?: boolean;
  is_bot?: boolean;
  profile?: { real_name?: string; display_name?: string };
}


interface DefaultStage {
  pipelineId: string;
  pipelineLabel: string | null;
  stageId: string;
  stageLabel: string | null;
}

let defaultStageCache: { ts: number; value: DefaultStage } | null = null;
const STAGE_CACHE_TTL = 60 * 60 * 1000;

async function resolveDefaultDealStage(): Promise<DefaultStage> {
  // Ancien chemin (jusqu'à la bascule) : Sales Pipeline / "Discovery Meeting
  // scheduled", par identifiant. Plus de recherche /disco/i sur les libellés ni
  // de repli sur pipelines[0] : un renommage ne doit jamais envoyer la carte
  // ailleurs. Les libellés ne servent qu'au message et à l'instantané.
  if (defaultStageCache && Date.now() - defaultStageCache.ts < STAGE_CACHE_TTL) {
    return defaultStageCache.value;
  }
  const { stages, pipelines } = await getStageLabels();
  const value: DefaultStage = {
    pipelineId: PIPELINE_IDS.sales,
    pipelineLabel: pipelines[PIPELINE_IDS.sales] ?? "Sales Pipeline",
    stageId: LEGACY_DISCOVERY_STAGE_ID,
    stageLabel: stages[LEGACY_DISCOVERY_STAGE_ID] ?? "Discovery Meeting scheduled",
  };
  defaultStageCache = { ts: Date.now(), value };
  return value;
}

function splitName(full: string | null | undefined): { firstname: string; lastname: string } {
  if (!full) return { firstname: "", lastname: "" };
  const tokens = full.trim().split(/\s+/);
  if (tokens.length === 0) return { firstname: "", lastname: "" };
  if (tokens.length === 1) return { firstname: tokens[0], lastname: "" };
  return {
    firstname: tokens[0],
    lastname: tokens.slice(1).join(" "),
  };
}

function domainFromEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const at = email.lastIndexOf("@");
  if (at < 0 || at === email.length - 1) return null;
  return email.slice(at + 1).toLowerCase();
}

async function findContactByEmail(email: string): Promise<string | null> {
  const rows = await hubspotSearchAll<{ id: string }>(
    "contacts",
    {
      filterGroups: [
        { filters: [{ propertyName: "email", operator: "EQ", value: email.toLowerCase() }] },
      ],
      properties: ["email"],
      limit: 1,
    },
    1,
  ).catch(() => []);
  return rows[0]?.id ?? null;
}

async function findCompanyByDomain(
  domain: string,
): Promise<{ id: string; name: string | null; ownerId: string | null } | null> {
  const rows = await hubspotSearchAll<{
    id: string;
    properties?: { name?: string | null; hubspot_owner_id?: string | null };
  }>(
    "companies",
    {
      filterGroups: [
        { filters: [{ propertyName: "domain", operator: "EQ", value: domain }] },
      ],
      properties: ["domain", "name", "hubspot_owner_id"],
      limit: 1,
    },
    1,
  ).catch(() => []);
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    name: row.properties?.name?.trim() || null,
    ownerId: row.properties?.hubspot_owner_id?.trim() || null,
  };
}

async function patchCompanyName(companyId: string, name: string): Promise<void> {
  await hubspotFetch(`/crm/v3/objects/companies/${companyId}`, "PATCH", {
    properties: { name },
  });
}

// Re-point the HubSpot owner of any object (used by the reassign path when a
// deal already exists and the admin re-validates with a different sales rep).
async function patchObjectOwner(
  objectType: "deals" | "contacts" | "companies",
  id: string,
  ownerId: string,
): Promise<void> {
  await hubspotFetch(`/crm/v3/objects/${objectType}/${id}`, "PATCH", {
    properties: { hubspot_owner_id: ownerId },
  });
}

async function createContact(
  email: string,
  contactName: string,
  ownerId: string,
  writeLifecycle: boolean,
): Promise<string> {
  const { firstname, lastname } = splitName(contactName);
  const properties: Record<string, string> = {
    email: email.toLowerCase(),
    firstname,
    lastname,
    hubspot_owner_id: ownerId,
  };
  // Réglage contact_lifecycle_write : plus de lifecycle à partir de la bascule
  // (règle de Gaëlle : le SalesOS ne touche pas au lifecycle).
  if (writeLifecycle) properties.lifecyclestage = "lead";
  const res = await hubspotFetch<{ id: string }>("/crm/v3/objects/contacts", "POST", { properties });
  return res.id;
}

async function patchContactName(contactId: string, contactName: string): Promise<void> {
  const { firstname, lastname } = splitName(contactName);
  if (!firstname && !lastname) return;
  await hubspotFetch(`/crm/v3/objects/contacts/${contactId}`, "PATCH", {
    properties: { firstname, lastname },
  });
}

async function createCompany(
  name: string,
  domain: string | null,
  ownerId: string,
): Promise<string> {
  const properties: Record<string, string> = { name, hubspot_owner_id: ownerId };
  if (domain) properties.domain = domain;
  const res = await hubspotFetch<{ id: string }>(
    "/crm/v3/objects/companies",
    "POST",
    { properties },
  );
  return res.id;
}

// The HubSpot deal "origin" property (label "Source") is a strict enumeration.
// Our internally-extracted lead source categories (see lib/lead-analysis.ts) do
// not all map onto it, so we translate the ones that do and leave the property
// unset for the rest. Writing an unknown property name ("source") or an invalid
// option both trigger a HubSpot 400, so we must be exact here. The raw source is
// still persisted to lead_analyses.extracted_source regardless.
const VALID_DEAL_ORIGINS = new Set([
  "Linkedin",
  "Cold call",
  "Email",
  "Referral",
  "Tradeshows",
  "Webinar",
  "Partnerships",
]);
const DEAL_ORIGIN_BY_SOURCE: Record<string, string> = {
  LinkedIn: "Linkedin",
  Recommandation: "Referral",
  Évènement: "Tradeshows",
};
function dealOriginFromSource(source: string | null): string | null {
  if (!source) return null;
  const mapped = DEAL_ORIGIN_BY_SOURCE[source] ?? source;
  return VALID_DEAL_ORIGINS.has(mapped) ? mapped : null;
}

async function createDeal(
  dealName: string,
  ownerId: string,
  pipelineId: string,
  stageId: string,
  source: string | null,
  chosenOrigin: string | null,
): Promise<string> {
  const properties: Record<string, string> = {
    dealname: dealName,
    hubspot_owner_id: ownerId,
    pipeline: pipelineId,
    dealstage: stageId,
  };
  const origin = chosenOrigin && isDealOrigin(chosenOrigin) ? chosenOrigin : dealOriginFromSource(source);
  if (origin) properties.origin = origin;
  const res = await hubspotFetch<{ id: string }>("/crm/v3/objects/deals", "POST", {
    properties,
  });
  return res.id;
}

interface SlackPostResult {
  ok: boolean;
  channel?: string;
  ts?: string;
  error?: string;
}

// Slack est en fin de parcours : un appel qui traîne ferait sauter la réponse
// HTTP alors que le deal est déjà créé. On borne (cf. hubspotFetch).
const SLACK_CALL_TIMEOUT_MS = 8_000;

async function slackPost(path: string, body: Record<string, unknown>): Promise<SlackPostResult> {
  const res = await fetch(`https://slack.com/api${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.SLACK_BOT_TOKEN}`,
      "Content-Type": "application/json",
    },
    signal: AbortSignal.timeout(SLACK_CALL_TIMEOUT_MS),
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as SlackPostResult;
  return data;
}

let slackMembersCache: { ts: number; members: SlackMember[] } | null = null;
const SLACK_MEMBERS_TTL = 5 * 60 * 1000;

async function loadSlackMembers(): Promise<SlackMember[]> {
  if (slackMembersCache && Date.now() - slackMembersCache.ts < SLACK_MEMBERS_TTL) {
    return slackMembersCache.members;
  }
  const res = await fetch("https://slack.com/api/users.list?limit=200", {
    headers: { Authorization: `Bearer ${process.env.SLACK_BOT_TOKEN}` },
    signal: AbortSignal.timeout(SLACK_CALL_TIMEOUT_MS),
  });
  const data = (await res.json()) as { ok: boolean; members?: SlackMember[] };
  if (!data.ok || !data.members) return [];
  slackMembersCache = { ts: Date.now(), members: data.members };
  return data.members;
}

async function findSlackUserIdByDisplayName(displayName: string): Promise<string | null> {
  const needle = displayName.trim().toLowerCase();
  if (!needle) return null;
  const members = await loadSlackMembers();
  const member = members.find((m) => {
    if (m.deleted || m.is_bot) return false;
    const realName = (m.profile?.real_name ?? "").toLowerCase();
    const displayName = (m.profile?.display_name ?? "").toLowerCase();
    return realName.includes(needle) || displayName.includes(needle);
  });
  return member?.id ?? null;
}

async function resolveSlackUserIdForOwner(hubspotOwnerId: string): Promise<string | null> {
  const { data: userRow } = await db
    .from("users")
    .select("slack_display_name")
    .eq("hubspot_owner_id", hubspotOwnerId)
    .maybeSingle();
  const displayName = (userRow as { slack_display_name?: string } | null)?.slack_display_name?.trim();
  if (!displayName) return null;
  return findSlackUserIdByDisplayName(displayName);
}

interface SnapshotPatch {
  deal_name: string | null;
  deal_stage: string | null;
  deal_stage_label: string | null;
  deal_pipeline_label: string | null;
  deal_amount: number | null;
  deal_close_date: string | null;
  deal_owner_id: string | null;
  deal_owner_name: string | null;
  deal_is_closed: boolean | null;
  deal_is_closed_won: boolean | null;
}

function snapshotPatch(snapshot: DealSnapshot | null): SnapshotPatch {
  if (!snapshot) {
    return {
      deal_name: null,
      deal_stage: null,
      deal_stage_label: null,
      deal_pipeline_label: null,
      deal_amount: null,
      deal_close_date: null,
      deal_owner_id: null,
      deal_owner_name: null,
      deal_is_closed: null,
      deal_is_closed_won: null,
    };
  }
  return {
    deal_name: snapshot.name || null,
    deal_stage: snapshot.stage || null,
    deal_stage_label: snapshot.stage_label,
    deal_pipeline_label: snapshot.pipeline_label,
    deal_amount: snapshot.amount,
    deal_close_date: snapshot.close_date,
    deal_owner_id: snapshot.owner_id,
    deal_owner_name: snapshot.owner_name,
    deal_is_closed: snapshot.is_closed,
    deal_is_closed_won: snapshot.is_closed_won,
  };
}

// Snapshot d'un deal qu'on vient de créer. Appeler fetchDealContext ici serait
// absurde : elle déclenche ~15 requêtes HubSpot (owners, pipelines, 3 assocs,
// puis meetings/calls/notes/emails) pour un deal vieux de 200ms, forcément
// vide. On a déjà toutes les valeurs sous la main, on écrit exactement le même
// patch sans un seul aller-retour réseau.
function createdDealPatch(args: {
  dealName: string;
  stage: DefaultStage;
  ownerId: string;
  ownerName: string | null;
}): SnapshotPatch {
  return {
    deal_name: args.dealName,
    deal_stage: args.stage.stageId,
    deal_stage_label: args.stage.stageLabel,
    deal_pipeline_label: args.stage.pipelineLabel,
    deal_amount: null,
    deal_close_date: null,
    deal_owner_id: args.ownerId,
    deal_owner_name: args.ownerName,
    deal_is_closed: false,
    deal_is_closed_won: false,
  };
}

// Écrit l'état "lead validé + deal rattaché". C'est la barrière d'idempotence :
// tant qu'elle n'est pas passée, un timeout laisse un deal HubSpot orphelin que
// la base ignore, et un nouveau clic sur "Validate" recréerait un doublon. Elle
// est donc appelée IMMÉDIATEMENT après la création du deal, avant les
// associations et Slack.
async function persistFinalized(args: {
  leadId: string;
  analysisId: string;
  validatedBy: string;
  contactId: string | null;
  dealId: string;
  source: string | null;
  patch: SnapshotPatch;
}): Promise<void> {
  const nowIso = new Date().toISOString();
  await db
    .from("leads")
    .update({
      validation_status: "validated",
      validated_by: args.validatedBy,
      validated_at: nowIso,
      analysis_status: "done",
      analyzed_at: nowIso,
    })
    .eq("id", args.leadId);

  await db
    .from("lead_analyses")
    .update({
      status: "done",
      hubspot_contact_id: args.contactId,
      hubspot_deal_id: args.dealId,
      match_strategy: "email",
      extracted_source: args.source,
      ...args.patch,
      updated_at: nowIso,
    })
    .eq("id", args.analysisId);
}

// Réconciliation après un 504 : le navigateur a perdu la réponse mais la
// fonction a pu finir son travail. Le modal interroge cet endpoint pour savoir
// si le deal existe déjà, au lieu d'afficher une erreur et de pousser au retry.
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  if (!user.is_admin) return NextResponse.json({ error: "Admin only" }, { status: 403 });

  const { id: leadId } = await params;
  const { data: lead } = await db
    .from("leads")
    .select("validation_status, last_analysis_id")
    .eq("id", leadId)
    .maybeSingle();
  const leadRow = lead as { validation_status: string; last_analysis_id: string | null } | null;
  if (!leadRow) return NextResponse.json({ error: "Lead not found" }, { status: 404 });

  let dealId: string | null = null;
  if (leadRow.last_analysis_id) {
    const { data: analysis } = await db
      .from("lead_analyses")
      .select("hubspot_deal_id")
      .eq("id", leadRow.last_analysis_id)
      .maybeSingle();
    dealId = (analysis as { hubspot_deal_id: string | null } | null)?.hubspot_deal_id ?? null;
  }

  // Validation sans carte (contact + tâche d'appel, à partir du 30/11) : la
  // tâche est le marqueur. Lecture tolérante (migration lead_call_task.sql).
  let taskId: string | null = null;
  const { data: extras, error: extrasErr } = await db.from("leads").select("hubspot_task_id").eq("id", leadId).maybeSingle();
  if (!extrasErr) taskId = (extras as { hubspot_task_id: string | null } | null)?.hubspot_task_id ?? null;

  return NextResponse.json({
    validationStatus: leadRow.validation_status,
    dealId,
    taskId,
    finalized: leadRow.validation_status === "validated" && (!!dealId || !!taskId),
  });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  if (!user.is_admin) return NextResponse.json({ error: "Admin only" }, { status: 403 });

  const { id: leadId } = await params;
  if (!leadId) return NextResponse.json({ error: "id is required" }, { status: 400 });

  if (!process.env.HUBSPOT_ACCESS_TOKEN) {
    return NextResponse.json({ error: "HUBSPOT_ACCESS_TOKEN missing" }, { status: 500 });
  }
  if (!process.env.SLACK_BOT_TOKEN) {
    return NextResponse.json({ error: "SLACK_BOT_TOKEN missing" }, { status: 500 });
  }

  let body: FinalizeBody;
  try {
    body = (await req.json()) as FinalizeBody;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const requestedUserId = body.userId?.trim();
  const fallbackOwnerId = body.ownerId?.trim();
  const companyName = body.companyName?.trim();
  const contactEmail = body.contactEmail?.trim().toLowerCase();
  const contactName = body.contactName?.trim() ?? "";
  const dealName = body.dealName?.trim() || companyName;
  const source = body.source?.trim() || null;

  if (!requestedUserId && !fallbackOwnerId) {
    return NextResponse.json({ error: "userId or ownerId required" }, { status: 400 });
  }
  if (!companyName) return NextResponse.json({ error: "companyName required" }, { status: 400 });
  if (!contactEmail) return NextResponse.json({ error: "contactEmail required" }, { status: 400 });
  if (!dealName) return NextResponse.json({ error: "dealName required" }, { status: 400 });

  // Resolve the owner: if a userId is provided, look up the user's
  // hubspot_owner_id and slack_display_name from the users table. This is the
  // primary path from the validation modal. Fallback to a raw HubSpot owner id
  // for legacy callers.
  let ownerId = fallbackOwnerId ?? "";
  let ownerSlackDisplayName: string | null = null;
  let ownerName: string | null = null;
  let ownerSlackUserId: string | null = null;
  let ownerEmail: string | null = null;
  if (requestedUserId) {
    const found = await loadLeadOwner(requestedUserId);
    if (!found.ok) return NextResponse.json({ error: found.error }, { status: 400 });
    ownerId = found.owner.hubspotOwnerId;
    ownerSlackDisplayName = found.owner.slackDisplayName;
    ownerName = found.owner.name;
    ownerSlackUserId = found.owner.slackUserId;
    ownerEmail = found.owner.email;
  }
  if (!ownerId) {
    return NextResponse.json({ error: "HubSpot owner not found" }, { status: 400 });
  }

  // Read the lead + last analysis (idempotency + slack_ts for threading)
  const { data: lead, error: leadErr } = await db
    .from("leads")
    .select("id, slack_ts, slack_channel_id, slack_permalink, last_analysis_id, validation_status, text")
    .eq("id", leadId)
    .single();
  if (leadErr || !lead) {
    return NextResponse.json({ error: leadErr?.message ?? "Lead not found" }, { status: 404 });
  }

  const leadRow = lead as {
    id: string;
    slack_ts: string | null;
    slack_channel_id: string | null;
    slack_permalink: string | null;
    last_analysis_id: string | null;
    validation_status: string;
    text: string | null;
  };

  if (!leadRow.last_analysis_id) {
    return NextResponse.json(
      { error: "Lead not analyzed. Run the analysis before finalizing." },
      { status: 400 },
    );
  }

  const { data: analysis } = await db
    .from("lead_analyses")
    .select("id, hubspot_contact_id, hubspot_deal_id")
    .eq("id", leadRow.last_analysis_id)
    .single();
  const analysisRow = analysis as {
    id: string;
    hubspot_contact_id: string | null;
    hubspot_deal_id: string | null;
  } | null;

  // ── Nouveau chemin (bascule du 30/11) ────────────────────────────────────
  // Source obligatoire parmi les valeurs autorisées, sur tous les chemins.
  const origin = body.origin?.trim() || null;
  const offerTypes = (body.offerTypes ?? []).filter(isOfferType) as OfferType[];
  const referringPartner = body.referringPartner?.trim() || null;
  const saleType = body.saleType ?? DEFAULT_SALE_TYPE;
  if (!isSaleType(saleType)) {
    return NextResponse.json({ error: "Sale type must be Direct or RFP." }, { status: 400 });
  }
  if (!origin || !isDealOrigin(origin)) {
    return NextResponse.json({ error: "Source is required (one of the allowed HubSpot values)." }, { status: 400 });
  }
  if (originNeedsPartner(origin) && !referringPartner) {
    return NextResponse.json({ error: "Referring partner is required for this Source." }, { status: 400 });
  }

  let creationMode: string;
  let writeLifecycle = true;
  try {
    const cutover = await loadCutoverState();
    creationMode = cutover.values.hubspot_creation;
    writeLifecycle = cutover.values.contact_lifecycle_write === "legacy";
  } catch (e) {
    // Échec fermé : sans réglages, on ne sait pas où créer la carte.
    return NextResponse.json({ error: e instanceof Error ? e.message : "Settings unavailable" }, { status: 503 });
  }

  const finalizeInput: FinalizeInput = {
    leadId,
    analysisId: analysisRow?.id ?? leadRow.last_analysis_id,
    validatedBy: {
      id: user.id,
      email: user.email ?? null,
      slackUserId: user.slack_user_id ?? null,
      name: user.name ?? null,
      hubspotOwnerId: user.hubspot_owner_id ?? null,
    },
    owner: { userId: requestedUserId ?? null, hubspotOwnerId: ownerId, name: ownerName, slackUserId: ownerSlackUserId, slackDisplayName: ownerSlackDisplayName, email: ownerEmail },
    companyName,
    contactName,
    contactEmail,
    dealName,
    origin,
    offerTypes,
    referringPartner,
    saleType,
    marketingChannel: source,
    linkDealId: body.dealAction === "link" ? analysisRow?.hubspot_deal_id ?? null : null,
    slackChannelId: leadRow.slack_channel_id,
    slackTs: leadRow.slack_ts,
    slackPermalink: leadRow.slack_permalink,
    leadText: leadRow.text,
  };

  // Une branche par valeur du réglage, échec fermé sur toute autre. "Create as
  // TEST" suit le mode : carte de test en prospection, tâche de test sinon
  // (ce qui permet de tester le chemin contact + tâche avant de le régler).
  let runner: ((input: FinalizeInput) => Promise<FinalizeResult>) | null = null;
  if (body.asTest) runner = creationMode === "prospection" ? finalizeLeadAsTest : finalizeLeadContactTaskAsTest;
  else if (creationMode === "contact_task") runner = finalizeLeadContactTask;
  else if (creationMode === "prospection") runner = finalizeLeadProspection;
  else if (creationMode === "frozen") {
    return NextResponse.json(
      { ok: false, error: "Lead validation is paused during the HubSpot cutover. Create the contact in HubSpot for now." },
      { status: 409 },
    );
  } else if (creationMode !== "legacy" || isAfterCutoverDate()) {
    // legacy après le 30/11 recréerait des deals dans l'ancien pipeline.
    return NextResponse.json(
      { ok: false, error: `Lead validation is not configured for this mode (hubspot_creation = ${creationMode}). Nothing was created.` },
      { status: 409 },
    );
  }

  if (runner) {
    try {
      const result = await runner(finalizeInput);
      if (!result.ok) return NextResponse.json({ ok: false, error: result.error }, { status: result.status });
      // Proposition du bot dans le fil du lead (validation Slack) : mise à jour, sans jamais faire échouer la validation.
      if (!result.test) {
        await syncProposalAfterWebDecision(leadId, { kind: "validated", actorName: user.name ?? user.email ?? null, ownerName: ownerName ?? null, ownerUserId: requestedUserId ?? null, taskId: result.taskId, contactId: result.contactId }).catch((e) =>
          console.warn("[leads/finalize] Slack proposal not updated:", e instanceof Error ? e.message : e),
        );
      }
      return NextResponse.json({
        ok: true,
        kind: result.kind,
        dealId: result.dealId,
        dealName: result.dealName,
        dealUrl: result.dealUrl,
        taskId: result.taskId,
        taskDueAt: result.taskDueAt,
        contactId: result.contactId,
        contactUrl: result.contactUrl,
        companyId: result.companyId,
        test: result.test,
        linked: result.linked,
        reused: result.reused,
        reassigned: result.reassigned,
        slackWarnings: result.warnings.length > 0 ? result.warnings : undefined,
      });
    } catch (e) {
      console.error("[leads/finalize] new path failed", e);
      return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "Finalize failed" }, { status: 500 });
    }
  }

  // ── Ancien chemin (jusqu'à la bascule) ───────────────────────────────────
  // A deal already linked does NOT mean "do nothing": the admin may be
  // re-validating to fix a wrong assignment. In that case we reassign the
  // existing deal (+ its contact/company) to the selected owner, re-validate
  // the lead, and re-notify in Slack - instead of the old silent skip that
  // left the lead stuck un-validated.
  const existingDealId = analysisRow?.hubspot_deal_id ?? null;

  // From here on we hit HubSpot / Slack / DB. Any throw (HubSpot error, network
  // hiccup, or a Netlify sync-function timeout ~26s) must still surface as JSON,
  // otherwise the client's res.json() crashes with "Unexpected end of JSON input"
  // and hides the real cause.
  // persistedDealId : une fois renseigné, l'essentiel est fait (deal créé +
  // rattaché en base). Un échec ultérieur (assoc, Slack) ne doit plus se
  // présenter comme un échec global au sales qui valide.
  let persistedDealId: string | null = null;
  try {
    let dealId: string;
    let contactId: string | null = analysisRow?.hubspot_contact_id ?? null;
    let companyId: string | null = null;
    let pipelineId: string | null = null;
    let stageId: string | null = null;
    let ownerDisplayName: string | null = ownerName;
    const domain = domainFromEmail(contactEmail);

    if (existingDealId) {
      // ── Reassign path ──────────────────────────────────────────────────
      // The deal already exists: don't create a duplicate. Re-point the owner
      // on the deal and its contact/company to the (possibly new) selected rep.
      dealId = existingDealId;
      if (!contactId) contactId = await findContactByEmail(contactEmail);
      if (contactId && contactName) await patchContactName(contactId, contactName).catch(() => null);
      if (domain) companyId = (await findCompanyByDomain(domain))?.id ?? null;
      // L'owner de l'entreprise n'est jamais modifié (demande de Gaëlle) : seuls
      // le deal et le contact suivent le commercial choisi.
      await Promise.allSettled([
        patchObjectOwner("deals", dealId, ownerId),
        contactId ? patchObjectOwner("contacts", contactId, ownerId) : Promise.resolve(),
      ]);
    } else {
      // ── Create path ────────────────────────────────────────────────────
      // 1. Resolve default deal stage
      const stage = await resolveDefaultDealStage();
      pipelineId = stage.pipelineId;
      stageId = stage.stageId;

      // 2. Reuse or create Contact. The modal is the canonical "validate the
      // lead" step, so when reusing an existing contact we still patch its name
      // with the value the admin confirmed.
      if (!contactId) contactId = await findContactByEmail(contactEmail);
      if (!contactId) contactId = await createContact(contactEmail, contactName, ownerId, writeLifecycle);
      else if (contactName) await patchContactName(contactId, contactName).catch(() => null);

      // 3. Reuse or create Company (by domain). HubSpot auto-creates a nameless
      // company when the contact is saved (domain-matching feature), so a found
      // match may have no `name` and no `hubspot_owner_id`. We always force the
      // company owner to match the deal owner picked in the validation modal.
      if (domain) {
        const found = await findCompanyByDomain(domain);
        if (found) {
          companyId = found.id;
          if (!found.name) await patchCompanyName(found.id, companyName).catch(() => null);
          // L'owner d'une entreprise existante n'est jamais modifié (demande de Gaëlle).
        }
      }
      if (!companyId) companyId = await createCompany(companyName, domain, ownerId);

      // 4. Create Deal
      dealId = await createDeal(dealName, ownerId, pipelineId, stageId, source, origin);

      // 5. Persist AVANT tout le reste : à partir d'ici le deal existe, la base
      // doit le savoir même si la requête est coupée juste après (Netlify tue
      // la réponse à ~26s alors que la fonction, elle, continue). Sans ça un
      // re-clic sur "Validate" repartait sur le chemin création = doublon.
      await persistFinalized({
        leadId,
        analysisId: analysisRow!.id,
        validatedBy: user.id,
        contactId,
        dealId,
        source,
        patch: createdDealPatch({ dealName, stage, ownerId, ownerName }),
      });
      persistedDealId = dealId;

      // 6. Associate (best-effort, parallel)
      await Promise.allSettled([
        hubspotAssociate("deals", dealId, "contacts", contactId!),
        hubspotAssociate("deals", dealId, "companies", companyId!),
        hubspotAssociate("contacts", contactId!, "companies", companyId!),
      ]);
    }

    // Chemin réassignation uniquement : le deal préexiste, son état réel n'est
    // connu que de HubSpot, donc on va le chercher (coûteux mais justifié ici).
    if (existingDealId) {
      const snapshot = await fetchDealContext(dealId).catch(() => null);
      ownerDisplayName = ownerName ?? snapshot?.owner_name ?? null;
      await persistFinalized({
        leadId,
        analysisId: analysisRow!.id,
        validatedBy: user.id,
        contactId,
        dealId,
        source,
        patch: snapshotPatch(snapshot),
      });
      persistedDealId = dealId;
    }

    // 7. Slack thread reply tagging the owner
    const portalId = process.env.NEXT_PUBLIC_HUBSPOT_PORTAL_ID;
    const dealUrl = portalId
      ? `https://app.hubspot.com/contacts/${portalId}/deal/${dealId}`
      : null;
    // Tag the sales in Slack. Prefer the slack_display_name we got from the
    // selected app user (always exact); fall back to looking up the user by
    // hubspot_owner_id when only an ownerId was provided.
    const slackOwnerUserId = ownerSlackDisplayName
      ? await findSlackUserIdByDisplayName(ownerSlackDisplayName).catch(() => null)
      : await resolveSlackUserIdForOwner(ownerId).catch(() => null);
    const ownerFallbackName =
      ownerSlackDisplayName || ownerDisplayName || "owner";
    const ownerTag = slackOwnerUserId
      ? `<@${slackOwnerUserId}>`
      : `@${ownerFallbackName}`;

    const leadLine = existingDealId
      ? "this lead has been reassigned to you. HubSpot deal:"
      : "this lead is yours! HubSpot deal created:";
    const slackText = dealUrl
      ? `${ownerTag} ${leadLine} <${dealUrl}|${dealName}>`
      : `${ownerTag} ${leadLine} ${dealName}`;

    const slackWarnings: string[] = [];
    if (leadRow.slack_channel_id && leadRow.slack_ts) {
      try {
        const res = await slackPost("/chat.postMessage", {
          channel: leadRow.slack_channel_id,
          thread_ts: leadRow.slack_ts,
          text: slackText,
        });
        if (!res.ok) slackWarnings.push(`postMessage in channel: ${res.error ?? "unknown"}`);
      } catch (e) {
        slackWarnings.push(`postMessage threw: ${e instanceof Error ? e.message : "unknown"}`);
      }
    } else {
      slackWarnings.push("Lead without slack_channel_id/ts, message not sent.");
    }

    // 8. Test phase: DM to the QA user (Arthur) with a summary.
    // The env var accepts either a Slack user id ("U123...") or a display/real
    // name we resolve via users.list.
    let testNotifSent = false;
    const testTarget = process.env.LEADS_TEST_NOTIFY_SLACK_USER_ID?.trim();
    if (testTarget) {
      try {
        const looksLikeSlackId = /^[UW][A-Z0-9]{6,}$/.test(testTarget);
        const testUserId = looksLikeSlackId
          ? testTarget
          : await findSlackUserIdByDisplayName(testTarget);
        if (!testUserId) {
          slackWarnings.push(`test DM: Slack user "${testTarget}" not found`);
        } else {
          const dm = await slackPost("/conversations.open", { users: testUserId });
          const dmChannel = dm.channel as string | undefined;
          if (dm.ok && dmChannel) {
            const summary = [
              `:white_check_mark: Lead finalisé via CoachelloHQ (phase test)`,
              `• Deal : ${dealUrl ? `<${dealUrl}|${dealName}>` : dealName}`,
              `• Owner attribué : ${ownerDisplayName ?? ownerId}`,
              `• Company : ${companyName} (id \`${companyId}\`)`,
              `• Contact : ${contactName || contactEmail} (id \`${contactId}\`)`,
              `• Origine : ${source ?? "non renseignée"}`,
              leadRow.slack_permalink ? `• Message original : ${leadRow.slack_permalink}` : null,
            ]
              .filter(Boolean)
              .join("\n");
            const res = await slackPost("/chat.postMessage", { channel: dmChannel, text: summary });
            testNotifSent = res.ok;
            if (!res.ok) slackWarnings.push(`test DM: ${res.error ?? "unknown"}`);
          } else {
            slackWarnings.push(`test DM open failed: ${dm.error ?? "unknown"}`);
          }
        }
      } catch (e) {
        slackWarnings.push(`test DM threw: ${e instanceof Error ? e.message : "unknown"}`);
      }
    }

    return NextResponse.json({
      ok: true,
      dealId,
      contactId,
      companyId,
      pipelineId,
      stageId,
      reassigned: !!existingDealId,
      testNotifSent,
      slackWarnings: slackWarnings.length > 0 ? slackWarnings : undefined,
    });
  } catch (e) {
    console.error("[leads/finalize] failed", e);
    const message = e instanceof Error ? e.message : "Finalize failed unexpectedly";
    // Deal déjà créé et rattaché : l'échec ne porte que sur du secondaire
    // (associations, Slack). Renvoyer une erreur rouge ici pousserait à un
    // retry inutile alors que la validation, elle, a bien eu lieu.
    if (persistedDealId) {
      return NextResponse.json({
        ok: true,
        dealId: persistedDealId,
        reassigned: !!existingDealId,
        slackWarnings: [`Deal créé, mais une étape secondaire a échoué : ${message}`],
      });
    }
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

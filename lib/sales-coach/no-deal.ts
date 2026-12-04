// Meeting Claap externe sans carte HubSpot : que dire, à qui, et quand.
//
// Avant le 30/11 : DM immédiat "Claap meeting with no HubSpot deal" à tous les
// Coachello du meeting + Arthur. Sur 60 jours, 25 alertes, dont une large
// majorité pour des meetings qui ne sont pas des ventes (partenaires, cabinet
// comptable, Banque de France, investisseur, formation, weekly interne).
//
// Règle du 30/11 : le commercial crée la carte (Prospection › R1 scheduled,
// avec contact et r1_date) AU MOMENT OÙ IL PREND LE R1, pas après. Une carte
// absente à la fin d'un meeting de vente est donc un oubli, pas un délai normal.
//
// Désormais (décision du 30/11, "ne pas embêter les commerciaux") :
//  1. le webhook ne dit rien, il programme une vérification à +30 min (le
//     temps que l'index de recherche et les associations HubSpot rattrapent
//     une carte toute neuve) ;
//  2. à l'échéance, HubSpot est revérifié (rapprochement exact : annonce,
//     lead, contact, r1_date, meeting précédent ; pas l'ancien résolveur par
//     supposition, déjà passé au webhook) : carte trouvée = rattachement +
//     analyse, sans message de ce module ;
//  3. un rappel déjà posté par le bot dans #1y-new-meetings pour un des
//     participants = silence (pas de doublon) ;
//  4. un juge lit le transcript : seul un meeting de vente avec un prospect,
//     classé avec certitude, donne UN DM aux commerciaux présents. Partenaire,
//     client, recrutement, fournisseur, doute ou erreur = silence ;
//  5. après un DM, revérification exacte (sans IA) toutes les heures pendant
//     7 jours : dès que la carte existe avec ce contact, la ligne est rattachée
//     et le debrief part.
//
// Mode : réglage sales_coach_no_deal_alerts (guide_defaults.hubspot_cutover,
// modifiable sans redéploiement). on = DM aux commerciaux ; test (défaut, et
// réglage illisible) = chaque décision, silencieuse ou non, arrive en une
// ligne dans le DM d'Arthur, personne d'autre n'est écrit.
// Échec fermé : colonne no_deal_check absente, juge en erreur, transcript
// illisible -> silence.

import type Anthropic from "@anthropic-ai/sdk";
import { db } from "@/lib/db";
import { loadCutoverState } from "@/lib/hubspot/cutover";
import { anthropicClient } from "@/lib/anthropic-client";
import { withForcedTool } from "@/lib/models/compat";
import { logUsage } from "@/lib/log-usage";
import { getClaapRecording, pickTranscriptUrl, extractTitleSearchHint } from "@/lib/claap";
import { fetchDealContext } from "@/lib/hubspot";
import { dmRecipient, findArthurFallbackRecipient, lookupSlackIdByEmail, type SlackRecipient } from "@/lib/slack/lookup";
import { stripEmDashes } from "@/lib/no-em-dash";
import { isTestRecording, resolveMeetingCard, type CardMatch } from "./deal-match";
import { triggerSalesCoachAnalysis } from "./trigger-analysis";
import { NO_DEAL_REASON_LABELS, NO_DEAL_VERDICT_LABELS, type NoDealCheck, type NoDealStatus, type NoDealVerdict } from "./no-deal-labels";

export { NO_DEAL_REASON_LABELS, NO_DEAL_VERDICT_LABELS, type NoDealCheck, type NoDealStatus, type NoDealVerdict };

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Délai entre la réception de l'enregistrement et la décision. Court : la carte
 * doit exister dès la prise du R1, on n'attend pas qu'elle soit créée après
 * coup, seulement que HubSpot (index de recherche, associations) soit à jour.
 */
export const NO_DEAL_DELAY_MS = 30 * 60_000;
/** Revérification exacte après un DM : fréquence et durée. */
const RECHECK_EVERY_MS = 55 * 60_000;
const RECHECK_FOR_MS = 7 * 86_400_000;
const LEASE_MS = 10 * 60_000;
const MAX_ATTEMPTS = 3;
// Sonnet et pas Haiku : décision rare (quelques meetings par semaine) où une
// erreur dérange un commercial. Haiku changeait d'avis d'un passage à l'autre
// sur les cas limites (cabinet partenaire présenté comme un prospect).
const JUDGE_MODEL = "claude-sonnet-5-5";
const MAX_TRANSCRIPT_CHARS = 15_000;
const MIN_TRANSCRIPT_CHARS = 1000;

/** Réglage sales_coach_no_deal_alerts. Illisible = test (échec fermé : aucun commercial n'est écrit). */
async function liveMode(): Promise<boolean> {
  try {
    return (await loadCutoverState()).values.sales_coach_no_deal_alerts === "on";
  } catch (e) {
    console.warn("[no-deal] settings unreadable, test mode:", errMsg(e));
    return false;
  }
}

interface Row {
  id: string;
  status: string;
  claap_recording_id: string | null;
  hubspot_deal_id: string | null;
  meeting_title: string | null;
  meeting_started_at: string | null;
  recorder_email: string | null;
  participants: { name?: string | null; email?: string | null }[] | null;
  internal_emails: string[] | null;
  company_snapshot: { name?: string | null; lifecyclestage?: string | null } | null;
  no_deal_check: NoDealCheck | null;
}

const ROW_COLUMNS =
  "id, status, claap_recording_id, hubspot_deal_id, meeting_title, meeting_started_at, recorder_email, participants, internal_emails, company_snapshot, no_deal_check";

async function loadRow(id: string): Promise<Row | null> {
  const { data, error } = await db.from("sales_coach_analyses").select(ROW_COLUMNS).eq("id", id).maybeSingle();
  if (!error) return (data as Row | null) ?? null;
  // Migration sales_coach_no_deal.sql absente : lecture sans la colonne. Sans
  // no_deal_check, processNoDealCheck ne fait rien (échec fermé) ; l'aperçu marche.
  console.warn(`[no-deal/${id}] no_deal_check not readable (apply supabase/migrations/sales_coach_no_deal.sql):`, error.message);
  const plain = await db.from("sales_coach_analyses").select(ROW_COLUMNS.replace(", no_deal_check", "")).eq("id", id).maybeSingle();
  if (plain.error || !plain.data) return null;
  return { ...(plain.data as unknown as Omit<Row, "no_deal_check">), no_deal_check: null };
}

async function writeCheck(id: string, check: NoDealCheck): Promise<void> {
  const { error } = await db.from("sales_coach_analyses").update({ no_deal_check: check }).eq("id", id);
  if (error) console.warn(`[no-deal/${id}] check not saved:`, error.message);
}

/**
 * Appelé par le webhook Claap (et rien d'autre) quand un meeting externe n'a
 * pas de carte. Ne réécrit jamais une vérification existante (rejeux Claap).
 * Colonne absente : rien n'est programmé, donc aucun message (échec fermé).
 */
export async function scheduleNoDealCheck(analysisId: string): Promise<boolean> {
  const check: NoDealCheck = { status: "pending", due_at: new Date(Date.now() + NO_DEAL_DELAY_MS).toISOString(), attempts: 0 };
  const { data, error } = await db
    .from("sales_coach_analyses")
    .update({ no_deal_check: check })
    .eq("id", analysisId)
    .is("no_deal_check", null)
    .select("id");
  if (error) {
    console.warn(`[no-deal/${analysisId}] not scheduled, no message will be sent (apply supabase/migrations/sales_coach_no_deal.sql):`, error.message);
    return false;
  }
  return (data ?? []).length > 0;
}

/** Lignes dont la décision est due (ou dont le traitement a été interrompu). */
export async function listDueNoDealChecks(limit = 10): Promise<string[]> {
  const now = new Date().toISOString();
  const [due, stale] = await Promise.all([
    db
      .from("sales_coach_analyses")
      .select("id")
      .eq("status", "awaiting_manual_deal")
      .eq("no_deal_check->>status", "pending")
      .lte("no_deal_check->>due_at", now)
      .limit(limit),
    db
      .from("sales_coach_analyses")
      .select("id")
      .eq("status", "awaiting_manual_deal")
      .eq("no_deal_check->>status", "processing")
      .lte("no_deal_check->>lease_until", now)
      .limit(limit),
  ]);
  if (due.error) console.warn("[no-deal] due list failed:", due.error.message);
  return [...new Set([...(due.data ?? []), ...(stale.data ?? [])].map((r) => r.id as string))].slice(0, limit);
}

/** Lignes alertées à revérifier (exact, sans IA), une fois par heure pendant 7 jours. */
export async function listAlertedToRecheck(limit = 20): Promise<string[]> {
  const { data, error } = await db
    .from("sales_coach_analyses")
    .select("id, no_deal_check")
    .eq("status", "awaiting_manual_deal")
    .eq("no_deal_check->>status", "alerted")
    .gte("no_deal_check->>decided_at", new Date(Date.now() - RECHECK_FOR_MS).toISOString())
    .limit(100);
  if (error) {
    console.warn("[no-deal] recheck list failed:", error.message);
    return [];
  }
  const cutoff = Date.now() - RECHECK_EVERY_MS;
  return ((data ?? []) as { id: string; no_deal_check: NoDealCheck | null }[])
    .filter((r) => !r.no_deal_check?.last_recheck_at || Date.parse(r.no_deal_check.last_recheck_at) < cutoff)
    .map((r) => r.id)
    .slice(0, limit);
}

/** Prise de la ligne : un seul traitement à la fois (mise à jour conditionnelle). */
async function claim(row: Row): Promise<NoDealCheck | null> {
  const current = row.no_deal_check;
  if (!current) return null;
  const leaseExpired = current.status === "processing" && (!current.lease_until || Date.parse(current.lease_until) < Date.now());
  if (current.status !== "pending" && !leaseExpired) return null;
  const next: NoDealCheck = {
    ...current,
    status: "processing",
    lease_until: new Date(Date.now() + LEASE_MS).toISOString(),
    attempts: (current.attempts ?? 0) + 1,
  };
  const { data, error } = await db
    .from("sales_coach_analyses")
    .update({ no_deal_check: next })
    .eq("id", row.id)
    .eq("no_deal_check->>status", current.status)
    .select("id");
  if (error || !(data ?? []).length) return null;
  return next;
}

function emailsOf(row: Row): { external: string[]; internal: string[]; all: string[] } {
  // Une adresse Coachello (.io, .ai...) n'est jamais externe.
  const external = [...new Set((row.participants ?? []).map((p) => (p.email ?? "").toLowerCase().trim()).filter((e) => e.includes("@") && !/@coachello\.[a-z.]+$/.test(e)))];
  const internal = [...new Set([...(row.internal_emails ?? []), row.recorder_email ?? ""].map((e) => e.toLowerCase().trim()).filter((e) => e.includes("@")))];
  return { external, internal, all: [...external, ...internal] };
}

async function resolveCard(row: Row, exactOnly: boolean): Promise<CardMatch> {
  const { all } = emailsOf(row);
  const recorder = row.recorder_email ?? "";
  return resolveMeetingCard({
    claapDealId: null,
    participantEmails: all,
    recorderEmail: recorder,
    titleHint: recorder ? extractTitleSearchHint(row.meeting_title, recorder) : null,
    meetingTitle: row.meeting_title,
    recordingId: row.claap_recording_id ?? "",
    meetingStartedAt: row.meeting_started_at,
    exactOnly,
  });
}

/**
 * Champs posés AVANT l'analyse pour qu'elle ne parte pas sur Slack :
 * sendSalesCoachSlack et sendMeetingRecapSlack s'arrêtent quand ils sont déjà
 * posés. Sert au rattachement tardif d'un vieux meeting (balayage, corrections).
 */
export const SLACK_SILENCED = () => {
  const now = new Date().toISOString();
  return { slack_sent_at: now, meeting_recap_slack_sent_at: now } as const;
};

/** Rattache la carte trouvée et lance l'analyse (qui enverra récap et debrief comme d'habitude, sauf `silent`). */
async function attachAndAnalyze(row: Row, match: CardMatch, siteOrigin: string | null, opts: { silent?: boolean } = {}): Promise<boolean> {
  if (!match.dealId) return false;
  const snapshot = await fetchDealContext(match.dealId).catch(() => null);
  const { data, error } = await db
    .from("sales_coach_analyses")
    .update({
      hubspot_deal_id: match.dealId,
      deal_snapshot: snapshot,
      meeting_type: "external",
      status: "pending",
      error_message: null,
      updated_at: new Date().toISOString(),
      ...(opts.silent ? SLACK_SILENCED() : {}),
    })
    .eq("id", row.id)
    .eq("status", "awaiting_manual_deal")
    .is("hubspot_deal_id", null)
    .select("id");
  if (error) throw new Error(`attach failed: ${error.message}`);
  if (!(data ?? []).length) return false;
  if (match.method) {
    const { error: mErr } = await db
      .from("sales_coach_analyses")
      .update({ deal_match_method: match.method, deal_match_detail: { ...match.detail, via: "no_deal_check" } })
      .eq("id", row.id);
    if (mErr) console.warn(`[no-deal/${row.id}] match method not saved:`, mErr.message);
  }
  if (!siteOrigin || !row.claap_recording_id || !process.env.CLAAP_API_TOKEN) {
    console.warn(`[no-deal/${row.id}] deal ${match.dealId} attached but analysis not started (origin or Claap token missing): the stuck-analysis cron will retry`);
    return true;
  }
  const rec = await getClaapRecording(row.claap_recording_id).catch(() => null);
  const transcriptUrl = rec ? pickTranscriptUrl(rec) : null;
  if (transcriptUrl) await triggerSalesCoachAnalysis({ origin: siteOrigin, id: row.id, transcriptUrl, logTag: "no-deal-attach", silent: opts.silent });
  return true;
}

/** Le bot de #1y-new-meetings a déjà posté un rappel "pas de carte" pour un des participants. */
async function remindedInNewMeetings(row: Row): Promise<boolean> {
  const { external } = emailsOf(row);
  if (!external.length) return false;
  const { data, error } = await db
    .from("meeting_announcements")
    .select("id, mode")
    .in("status", ["proposed", "awaiting_info", "failed"])
    .not("bot_message_ts", "is", null)
    .overlaps("contact_emails", external)
    .gte("created_at", new Date(Date.now() - 30 * 86_400_000).toISOString())
    .limit(5);
  if (error) return false;
  const test = isTestRecording(row.claap_recording_id);
  return ((data ?? []) as { mode: string }[]).some((a) => (test ? a.mode === "test" : a.mode === "live"));
}

// ── Juge : vente prospect ou pas ────────────────────────────────────────────

const JUDGE_SYSTEM_PROMPT = `Tu tries un meeting Claap externe que CoachelloHQ n'a rattaché à aucune carte HubSpot. Coachello vend du coaching (coachs humains et AI role-play) à des entreprises.
Seul un meeting de VENTE avec un PROSPECT justifie de relancer un commercial pour qu'il crée la carte. Dans tous les autres cas, on ne dit rien.

Catégories :
- prospect_sales : un membre de Coachello découvre le besoin, présente, démontre ou négocie l'offre Coachello face à une organisation qui pourrait l'acheter et n'est pas encore cliente (R1, démo, suivi commercial, proposition, appel d'offres).
- client : l'organisation est déjà cliente (suivi de programme, onboarding, bilan, renouvellement, extension).
- partner : partenaire, revendeur, cabinet de conseil, organisme de formation, éditeur ou apporteur d'affaires avec qui Coachello s'associe ou co-construit une offre, même si un client final est cité. Si l'interlocuteur compte revendre, intégrer ou proposer Coachello à SES propres clients, c'est partner, même quand Coachello lui présente toute son offre. Préparer avec un partenaire une soutenance devant un client final, c'est partner.
- recruitment : coach freelance, candidat, entretien d'embauche, intervenant.
- other : tout le reste. Fournisseur ou prestataire de Coachello (expert-comptable, banque, outil, agence), investisseur, enquête, presse, événement, formation suivie par Coachello, conversation interne.

Règles :
- Dis d'abord QUI VEND À QUI (champ seller) : "coachello" si Coachello présente son offre à l'interlocuteur pour qu'il l'achète ; "external" si l'interlocuteur présente SON produit ou service à Coachello (Coachello est l'acheteur : outil, prestataire, agence, cadeau d'outbound...) ; "neither" sinon (partenariat, suivi, formation, recrutement).
- prospect_sales exige seller = "coachello". Si seller = "external", c'est "other", même si Coachello se montre intéressé.
- certain = true seulement si le transcript le montre sans ambiguïté. Au moindre doute, certain = false.
- Asymétrie : relancer à tort un commercial pour un meeting qui n'est pas une vente est pire que manquer un rappel (la carte peut être rattachée plus tard depuis CoachelloHQ).
- Une organisation qui se présente comme prestataire ou partenaire de Coachello n'est pas un prospect, même si elle parle de clients.

Réponds UNIQUEMENT via l'outil \`classify_meeting\`.`;

const JUDGE_TOOL: Anthropic.Tool = {
  name: "classify_meeting",
  description: "Classe un meeting externe sans carte HubSpot.",
  input_schema: {
    type: "object" as const,
    properties: {
      seller: { type: "string", enum: ["coachello", "external", "neither"], description: "Qui vend à qui dans ce meeting." },
      verdict: { type: "string", enum: ["prospect_sales", "client", "partner", "recruitment", "other"] },
      certain: { type: "boolean" },
      company: { type: ["string", "null"], description: "Organisation des interlocuteurs externes, si elle est claire." },
      reasoning: { type: "string", description: "1 à 2 phrases avec l'indice décisif." },
    },
    required: ["seller", "verdict", "certain", "company", "reasoning"],
  },
};

interface JudgeResult {
  seller: "coachello" | "external" | "neither";
  verdict: NoDealVerdict;
  certain: boolean;
  company: string | null;
  reasoning: string;
}

async function readTranscript(row: Row): Promise<string | null> {
  if (!row.claap_recording_id || !process.env.CLAAP_API_TOKEN) return null;
  const rec = await getClaapRecording(row.claap_recording_id).catch(() => null);
  const url = rec ? pickTranscriptUrl(rec) : null;
  if (!url) return null;
  const res = await fetch(url).catch(() => null);
  if (!res?.ok) return null;
  const text = (await res.text()).trim();
  return text.length >= MIN_TRANSCRIPT_CHARS ? text : null;
}

async function judge(row: Row, transcript: string): Promise<JudgeResult | null> {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  const { external, internal } = emailsOf(row);
  const company = row.company_snapshot;
  const userMsg = [
    `Titre : ${row.meeting_title ?? "(sans titre)"}`,
    `Coachello présents : ${internal.join(", ") || "(inconnus)"}`,
    `Participants externes (invitation) : ${external.join(", ") || "(aucun capté)"}`,
    `Société HubSpot trouvée par le domaine : ${company?.name ? `${company.name} (lifecycle ${company.lifecyclestage ?? "?"})` : "(aucune)"}`,
    ``,
    `## Transcript${transcript.length > MAX_TRANSCRIPT_CHARS ? " (début)" : ""}`,
    transcript.slice(0, MAX_TRANSCRIPT_CHARS),
  ].join("\n");
  try {
    const client = anthropicClient({ timeout: 60_000 });
    const msg = await client.messages
      .stream(
        withForcedTool(
          {
            model: JUDGE_MODEL,
            max_tokens: 600,
            system: JUDGE_SYSTEM_PROMPT,
            messages: [{ role: "user", content: userMsg }],
            tools: [JUDGE_TOOL],
          },
          JUDGE_TOOL.name,
        ),
      )
      .finalMessage();
    logUsage(null, JUDGE_MODEL, msg.usage.input_tokens, msg.usage.output_tokens, "sales_coach_no_deal_check");
    const block = msg.content.find((b) => b.type === "tool_use");
    if (!block || !("input" in block)) return null;
    const out = block.input as Partial<JudgeResult>;
    const verdicts: NoDealVerdict[] = ["prospect_sales", "client", "partner", "recruitment", "other"];
    if (!out.verdict || !verdicts.includes(out.verdict)) return null;
    const seller = out.seller === "coachello" || out.seller === "external" ? out.seller : "neither";
    // Garde-fou en code : une "vente prospect" où Coachello n'est pas le vendeur
    // n'en est pas une (cas réel : un fournisseur d'outbound qui démarche Quentin).
    const verdict: NoDealVerdict = out.verdict === "prospect_sales" && seller !== "coachello" ? "other" : out.verdict;
    return {
      seller,
      verdict,
      certain: out.certain === true,
      company: typeof out.company === "string" && out.company.trim() ? out.company.trim() : null,
      reasoning: typeof out.reasoning === "string" ? out.reasoning.slice(0, 400) : "",
    };
  } catch (e) {
    console.warn(`[no-deal/${row.id}] judge failed:`, errMsg(e));
    return null;
  }
}

// ── Messages ────────────────────────────────────────────────────────────────

const appUrl = () => process.env.NEXT_PUBLIC_APP_URL || process.env.URL || "";

function meetingDate(iso: string | null): string | null {
  if (!iso || Number.isNaN(Date.parse(iso))) return null;
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", weekday: "short", day: "numeric", month: "short" }).format(new Date(iso));
}

function withWhom(row: Row, company: string | null): string {
  const people = (row.participants ?? [])
    // Un nom avec des chiffres est une salle ou un équipement ("A-Lightwell-D06-...") : l'email à la place.
    .map((p) => (p.name?.trim() && !/\d/.test(p.name) ? p.name.trim() : p.email || ""))
    .filter(Boolean)
    .slice(0, 3)
    .join(", ");
  const org = company || row.company_snapshot?.name || null;
  if (people && org) return `${people} (${org})`;
  return people || org || "an external contact";
}

function alertText(row: Row, company: string | null): string {
  const date = meetingDate(row.meeting_started_at);
  const link = appUrl() ? `${appUrl()}/sales-coach?id=${row.id}` : null;
  return stripEmDashes(
    [
      `:mag: *No HubSpot card found* for "${row.meeting_title ?? "Untitled"}"${date ? ` (${date})` : ""} with ${withWhom(row, company)}.`,
      `Create it now in HubSpot (Prospection › R1 scheduled)${link ? `, or <${link}|link it in CoachelloHQ>` : ""}.`,
    ].join("\n"),
  );
}

/** Commerciaux du meeting (rôle sales), sinon la personne qui a enregistré. Jamais Arthur en copie. */
async function salesRecipients(row: Row): Promise<SlackRecipient[]> {
  const { internal } = emailsOf(row);
  if (!internal.length) return [];
  const { data } = await db.from("users").select("email, slack_user_id, sales_roles, is_sales").in("email", internal);
  const users = (data ?? []) as { email: string; slack_user_id: string | null; sales_roles: string[] | null; is_sales: boolean | null }[];
  const sales = users.filter((u) => (u.sales_roles ?? []).length > 0 || u.is_sales);
  const recorder = (row.recorder_email ?? "").toLowerCase();
  const targets = sales.length ? sales : users.filter((u) => u.email.toLowerCase() === recorder);
  const out: SlackRecipient[] = [];
  for (const u of targets) {
    const memberId = u.slack_user_id || (await lookupSlackIdByEmail(u.email).catch(() => null));
    if (memberId && !out.some((r) => r.memberId === memberId)) out.push({ memberId, email: u.email });
  }
  return out;
}

/** Mode test : une ligne dans le DM d'Arthur, pour chaque décision. */
async function testLine(text: string): Promise<void> {
  const arthur = await findArthurFallbackRecipient().catch(() => null);
  if (!arthur) return;
  await dmRecipient(arthur.memberId, stripEmDashes(text)).catch((e) => console.warn("[no-deal] test DM failed:", errMsg(e)));
}

function silentLine(row: Row, reason: string, judged?: JudgeResult | null): string {
  const verdict = judged ? `\n*AI:* ${NO_DEAL_VERDICT_LABELS[judged.verdict]}${judged.certain ? "" : " (not certain)"}${judged.reasoning ? `, ${judged.reasoning}` : ""}` : "";
  return `:test_tube: Test · Claap meeting with no card, I stay silent: "${row.meeting_title ?? "Untitled"}" with ${withWhom(row, judged?.company ?? null)}.\n*Reason:* ${NO_DEAL_REASON_LABELS[reason] ?? reason}${verdict}`;
}

// ── Traitements ─────────────────────────────────────────────────────────────

export interface NoDealOutcome {
  id: string;
  status: NoDealStatus | "skipped";
  reason?: string;
}

/** Décision due (webhook + 30 min). Ne lève jamais. */
export async function processNoDealCheck(id: string, siteOrigin: string | null): Promise<NoDealOutcome> {
  const row = await loadRow(id);
  if (!row?.no_deal_check) return { id, status: "skipped", reason: "no_check" };
  const claimed = await claim(row);
  if (!claimed) return { id, status: "skipped", reason: "not_claimable" };
  const test = !(await liveMode());
  const finish = async (patch: Partial<NoDealCheck> & { status: NoDealStatus }): Promise<NoDealOutcome> => {
    await writeCheck(id, { ...claimed, ...patch, lease_until: null, decided_at: new Date().toISOString(), test });
    return { id, status: patch.status, reason: patch.reason ?? undefined };
  };

  try {
    if (row.status !== "awaiting_manual_deal" || row.hubspot_deal_id) return finish({ status: "linked", reason: "linked_elsewhere" });

    // 1. HubSpot revérifié : la carte a pu être créée depuis le meeting.
    // Rapprochement exact seulement : l'ancien résolveur par supposition
    // (domaine, nom, IA) a déjà échoué au webhook ; s'il "trouvait" plus tard,
    // il pourrait accrocher un meeting partenaire à une carte (récap, debrief
    // et demande de confirmation envoyés pour rien).
    const match = await resolveCard(row, true);
    if (match.dealId && (await attachAndAnalyze(row, match, siteOrigin))) {
      if (test) await testLine(`:test_tube: Test · Claap meeting with no card at first: card ${match.dealId} found when re-checking (${match.method ?? "?"}), analysis started. No message from me.`);
      return finish({ status: "linked", reason: "card_found", linked_deal_id: match.dealId, linked_method: match.method });
    }

    // 2. Le bot de #1y a déjà relancé : pas de doublon.
    if (await remindedInNewMeetings(row)) {
      if (test) await testLine(silentLine(row, "reminded_in_1y"));
      return finish({ status: "silent", reason: "reminded_in_1y" });
    }

    // 3. Juge sur le transcript.
    const transcript = await readTranscript(row);
    if (!transcript) {
      if (test) await testLine(silentLine(row, "no_transcript"));
      return finish({ status: "silent", reason: "no_transcript" });
    }
    const judged = await judge(row, transcript);
    if (!judged) {
      if (test) await testLine(silentLine(row, "classification_failed"));
      return finish({ status: "silent", reason: "classification_failed" });
    }
    const verdictPatch = { verdict: judged.verdict, certain: judged.certain, company: judged.company, reasoning: judged.reasoning };
    if (judged.verdict !== "prospect_sales" || !judged.certain) {
      const reason = judged.verdict !== "prospect_sales" ? "not_a_prospect_meeting" : "not_certain";
      if (test) await testLine(silentLine(row, reason, judged));
      return finish({ status: "silent", reason, ...verdictPatch });
    }

    // 4. Vente prospect certaine : un DM aux commerciaux présents.
    const recipients = await salesRecipients(row);
    if (!recipients.length) {
      if (test) await testLine(silentLine(row, "no_recipient", judged));
      return finish({ status: "silent", reason: "no_recipient", ...verdictPatch });
    }
    const text = alertText(row, judged.company);
    if (test) {
      await testLine(`:test_tube: Test · in live mode this DM goes to ${recipients.map((r) => r.email).join(", ")} (AI: ${judged.reasoning})\n\n${text}`);
    } else {
      let sent = 0;
      for (const r of recipients) {
        try {
          await dmRecipient(r.memberId, text);
          sent++;
        } catch (e) {
          console.warn(`[no-deal/${id}] DM to ${r.email} failed:`, errMsg(e));
        }
      }
      if (!sent) return finish({ status: "silent", reason: "no_recipient", ...verdictPatch });
    }
    return finish({ status: "alerted", reason: "alerted", recipients: recipients.map((r) => r.email), last_recheck_at: new Date().toISOString(), ...verdictPatch });
  } catch (e) {
    console.error(`[no-deal/${id}] failed:`, errMsg(e));
    // Erreur avant toute décision : nouvel essai dans 30 min, puis silence.
    if ((claimed.attempts ?? 1) < MAX_ATTEMPTS) {
      await writeCheck(id, { ...claimed, status: "pending", lease_until: null, due_at: new Date(Date.now() + 30 * 60_000).toISOString(), reason: errMsg(e).slice(0, 200) });
      return { id, status: "pending", reason: "retry" };
    }
    return finish({ status: "error", reason: errMsg(e).slice(0, 200) });
  }
}

// ── Balayage quotidien ──────────────────────────────────────────────────────
//
// Règle du 04/12/2026. Avant, un meeting resté sans carte n'était revérifié
// qu'une fois (+30 min), puis pendant 7 jours après un DM. Une carte créée
// plus tard ne récupérait jamais son meeting : BackerSkeie (meeting du 19/11,
// carte du 23/11), Russell Stover (06/11, carte du 09/11). Chaque matin, les
// meetings en attente des 30 derniers jours sont revérifiés en exact (sans IA,
// sans message de ce module). Carte trouvée : rattachement et analyse ; le
// récap et le debrief partent si le meeting a moins de 7 jours, sinon
// l'analyse tourne en silencieux (le commercial n'a que faire d'un récap d'il
// y a un mois) : ni Slack ni parcours de la carte, le rescoring régulier
// reprend le score.

export const SWEEP_WINDOW_DAYS = 30;
const SWEEP_SILENT_AFTER_DAYS = 7;

/** Meetings en attente de carte à revérifier (hors vérifications en cours). */
export async function listAwaitingToSweep(limit = 200): Promise<string[]> {
  const { data, error } = await db
    .from("sales_coach_analyses")
    .select("id, no_deal_check")
    .eq("status", "awaiting_manual_deal")
    .is("hubspot_deal_id", null)
    .gte("meeting_started_at", new Date(Date.now() - SWEEP_WINDOW_DAYS * 86_400_000).toISOString())
    .order("meeting_started_at", { ascending: false })
    .limit(limit);
  if (error) {
    console.warn("[no-deal] sweep list failed:", error.message);
    return [];
  }
  return ((data ?? []) as { id: string; no_deal_check: NoDealCheck | null }[])
    .filter((r) => r.no_deal_check?.status !== "pending" && r.no_deal_check?.status !== "processing")
    .map((r) => r.id);
}

/** Revérifie un meeting en attente. Ne lève jamais. */
export async function sweepAwaitingMeeting(id: string, siteOrigin: string | null): Promise<NoDealOutcome> {
  const row = await loadRow(id);
  if (!row || row.status !== "awaiting_manual_deal" || row.hubspot_deal_id) return { id, status: "skipped", reason: "not_awaiting" };
  const check = row.no_deal_check;
  if (check?.status === "pending" || check?.status === "processing") return { id, status: "skipped", reason: "decision_pending" };
  try {
    const match = await resolveCard(row, true);
    const now = new Date().toISOString();
    if (!match.dealId) {
      if (check) await writeCheck(id, { ...check, swept_at: now });
      return { id, status: "skipped", reason: "no_card" };
    }
    const started = row.meeting_started_at ? Date.parse(row.meeting_started_at) : NaN;
    const silent = !Number.isFinite(started) || Date.now() - started > SWEEP_SILENT_AFTER_DAYS * 86_400_000;
    if (!(await attachAndAnalyze(row, match, siteOrigin, { silent }))) return { id, status: "skipped", reason: "not_attached" };
    await writeCheck(id, {
      ...(check ?? { due_at: now }),
      status: "linked",
      reason: "card_found_by_sweep",
      linked_deal_id: match.dealId,
      linked_method: match.method,
      linked_after_alert: check?.status === "alerted",
      lease_until: null,
      decided_at: check?.decided_at ?? now,
      swept_at: now,
      silent_attach: silent,
    });
    console.log(`[no-deal/${id}] sweep: card ${match.dealId} found (${match.method ?? "?"}), analysis started${silent ? " without Slack" : ""}`);
    return { id, status: "linked", reason: "card_found_by_sweep" };
  } catch (e) {
    console.warn(`[no-deal/${id}] sweep failed:`, errMsg(e));
    return { id, status: "error", reason: errMsg(e).slice(0, 200) };
  }
}

/** Balayage complet, lancé chaque matin par sales-coach-meeting-sweep-scheduled. */
export async function sweepAwaitingMeetings(siteOrigin: string | null): Promise<{ checked: number; linked: string[]; errors: number }> {
  const ids = await listAwaitingToSweep();
  const linked: string[] = [];
  let errors = 0;
  for (const id of ids) {
    const res = await sweepAwaitingMeeting(id, siteOrigin);
    if (res.status === "linked") linked.push(id);
    if (res.status === "error") errors++;
  }
  return { checked: ids.length, linked, errors };
}

/**
 * Aperçu sans effet (scripts/test-no-deal.mts) : même chaîne de décision, sans
 * écriture, sans rattachement, sans message. `skipResolve` évite les appels
 * HubSpot du rapprochement complet.
 */
export async function previewNoDealDecision(
  id: string,
  opts: { skipResolve?: boolean } = {},
): Promise<{ id: string; title: string | null; decision: "card_found" | "silent" | "alert"; reason: string; match?: CardMatch; judged?: JudgeResult | null; recipients?: string[]; text?: string }> {
  const row = await loadRow(id);
  if (!row) throw new Error(`analysis ${id} not readable`);
  const base = { id, title: row.meeting_title };
  if (!opts.skipResolve) {
    const match = await resolveCard(row, true);
    if (match.dealId) return { ...base, decision: "card_found", reason: `card ${match.dealId} (${match.method})`, match };
  }
  if (await remindedInNewMeetings(row)) return { ...base, decision: "silent", reason: "reminded_in_1y" };
  const transcript = await readTranscript(row);
  if (!transcript) return { ...base, decision: "silent", reason: "no_transcript" };
  const judged = await judge(row, transcript);
  if (!judged) return { ...base, decision: "silent", reason: "classification_failed" };
  if (judged.verdict !== "prospect_sales" || !judged.certain) {
    return { ...base, decision: "silent", reason: judged.verdict !== "prospect_sales" ? "not_a_prospect_meeting" : "not_certain", judged };
  }
  const recipients = await salesRecipients(row);
  if (!recipients.length) return { ...base, decision: "silent", reason: "no_recipient", judged };
  return { ...base, decision: "alert", reason: "alerted", judged, recipients: recipients.map((r) => r.email), text: alertText(row, judged.company) };
}

/**
 * Après un DM : la carte existe-t-elle maintenant ? Rapprochement exact
 * seulement (annonce, lead, contact, r1_date, meeting précédent), sans appel
 * IA. Ne lève jamais.
 */
export async function recheckAlertedNoDeal(id: string, siteOrigin: string | null): Promise<NoDealOutcome> {
  const row = await loadRow(id);
  const check = row?.no_deal_check;
  if (!row || check?.status !== "alerted") return { id, status: "skipped" };
  if (row.status !== "awaiting_manual_deal" || row.hubspot_deal_id) {
    await writeCheck(id, { ...check, status: "linked", reason: "linked_elsewhere", linked_after_alert: true });
    return { id, status: "linked", reason: "linked_elsewhere" };
  }
  try {
    const match = await resolveCard(row, true);
    if (match.dealId && (await attachAndAnalyze(row, match, siteOrigin))) {
      await writeCheck(id, { ...check, status: "linked", reason: "card_found", linked_deal_id: match.dealId, linked_method: match.method, linked_after_alert: true, last_recheck_at: new Date().toISOString() });
      return { id, status: "linked", reason: "card_found" };
    }
  } catch (e) {
    console.warn(`[no-deal/${id}] recheck failed:`, errMsg(e));
  }
  await writeCheck(id, { ...check, last_recheck_at: new Date().toISOString() });
  return { id, status: "alerted" };
}

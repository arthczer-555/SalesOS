import Anthropic from "@anthropic-ai/sdk";
import { stageRole } from "@/lib/hubspot/pipeline-model";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logUsage } from "../log-usage";
import { NO_EM_DASH_RULE } from "@/lib/no-em-dash";
import type { DealSnapshot } from "../hubspot";
import { renderDealContextForPrompt } from "../hubspot";
import { extractTitleSearchHint } from "../claap";
import {
  dedupeRecipients,
  dmRecipient,
  findArthurFallbackRecipient,
  formatForwardChannelHeader,
  formatTestModeHeader,
  resolveMeetingParticipantRecipients,
  type MeetingRecipient,
} from "./slack-recipients";
import {
  MAX_LANG_ATTEMPTS,
  detectOutputLang,
  findLangMismatch,
  outputLangDirective,
  outputLangName,
  outputLangRetryReminder,
  type OutputLang,
} from "./language";
import { anthropicClient } from "@/lib/anthropic-client";
import { withForcedTool } from "@/lib/models/compat";
import {
  nextBandGap,
  criterionEvidenceText,
  CRITERION_GOALS,
  SCORE_BAND_DISPLAY,
  SCORE_BAND_LABELS,
  type BantLevel,
  type BantScore,
} from "@/lib/deals/bant";
import type { KunaEntry } from "@/lib/deals/kuna";
import { normalizeRecapBullets } from "./analysis-check";
import { wrapPriorContext } from "./meeting-context";

// Sonnet depuis le 04/12/2026 : sur Haiku 4.5, le récap inventait des faits
// (programme et effectif d'un meeting précédent, titres de poste transférés à
// la mauvaise personne). Surchargeable par model_preferences.meeting_recap.
export const DEFAULT_RECAP_MODEL = "claude-sonnet-5-5";

export type Audience = "client" | "prospect";

export type MeetingRecap = {
  context: string;
  need: string;
  risks_competition: string;
  opportunities: string;
  next_steps: string;
};

const RECAP_FIELDS: (keyof MeetingRecap)[] = [
  "context",
  "need",
  "risks_competition",
  "opportunities",
  "next_steps",
];

export const MEETING_RECAP_SYSTEM_PROMPT = `Tu es un analyste sales senior chez Coachello. À partir d'un transcript de meeting (et éventuellement du contexte global du deal HubSpot), tu produis un recap structuré en 5 sections, dans le style des debriefs internes Coachello.

Règles dures :
- Réponds UNIQUEMENT via l'outil \`meeting_recap\`.
- Langue : la langue de sortie est imposée à la fin du message utilisateur (section « LANGUE DE SORTIE » ou « OUTPUT LANGUAGE »). Rédige les 5 sections dans cette langue, même si le transcript, le contexte HubSpot ou l'exemple ci-dessous sont dans une autre. Une réponse dans une autre langue est rejetée. Les labels (Context, Need, etc.) sont injectés côté client - ne les répète pas dans tes valeurs.
- **Format STRICT de chaque section : 1 à 3 bullet points courts.** Un bullet = une ligne commençant par \`- \` (tiret + espace), MAX 15 mots, idéalement 8-12. Sépare chaque bullet par un VRAI saut de ligne (touche Entrée), JAMAIS par les caractères littéraux backslash-n. Aucune phrase composée, aucun paragraphe, aucun sous-bullet. Style télégraphique, dense, scannable en 5 secondes.
- N'invente JAMAIS de chiffres, montants, noms, dates, industries, employés, localisations qui ne sont pas dans les sources fournies (transcript, deal HubSpot, société HubSpot, contacts HubSpot).
- **Le récap ne décrit QUE ce meeting.** Le bloc « CONTEXTE CONNU AVANT CE MEETING » (HubSpot, meetings précédents) n'a pas été dit pendant le call : n'en reprends aucun fait (programme, effectif, chiffre, date) comme s'il venait de ce meeting. Il sert seulement à nommer un interlocuteur ou son rôle quand le call ne le dit pas, et un titre de poste ne s'attribue qu'à la personne qui porte exactement ce nom.
- Le bloc « Faits du meeting » fait foi : date (calcule les dates relatives depuis elle, garde l'expression telle quelle si elle est vague, n'invente ni jour ni année), qui est Coachello, qui est externe, qui a parlé. Un externe d'une autre société que celle du deal (partenaire, cabinet) n'est ni Coachello ni le client : nomme-le comme tel. N'attribue aucune parole à quelqu'un qui n'a pas parlé, et attribue chaque demande à la personne qui l'a faite.
- Si une section n'a vraiment rien d'utile à dire à partir des sources, **laisse-la complètement vide** (chaîne vide ""). Ne mets pas de phrase placeholder type "Aucun risque identifié" - préfère le vide. Mieux vaut un recap court et dense qu'un recap rempli de fluff.
- Priorise impitoyablement : si tu hésites entre 2 et 3 bullets, garde 2. Le lecteur veut l'essentiel en 30 secondes max.
- ${NO_EM_DASH_RULE}

---

## Si audience = CLIENT (compte gagné / Customer Success / passation)

Structure compacte, orientée Customer Success - pas de BANT, pas de concurrence.

1. **context** - Qui + rôle, objectif du meeting, statut compte. Ex: \`- Jessie (DRH Messika) + Julie/Baptiste (Coachello) - réalignement post-congés\`
2. **need** - Demandes du client (features, expansion, clarifications). Une demande = un bullet.
3. **risks_competition** - Uniquement risques INTERNES (insatisfactions, churn, blocages). Pas de concurrence.
4. **opportunities** - Upsells, use cases adjacents, expansion vers d'autres équipes.
5. **next_steps** - Actions concrètes pour le CSM/AE. Verbes d'action.

---

## Si audience = PROSPECT (deal en cours)

Structure orientée discovery / qualification - les signaux **BANT** et **BOSCHE** doivent transparaître dans les bullets pertinents (sans label explicite).

1. **context** - 1-3 bullets max parmi : interlocuteur (nom + rôle + niveau d'autorité : DM / influencer / champion / end-user), objet du meeting, contexte organisationnel pertinent (industrie/taille si disco), trigger / pain. Ne liste PAS tout - sélectionne les 2-3 infos les plus utiles.
2. **need** - Besoins prospect : features demandées, contraintes (langues, volumes), Budget si mentionné. Un besoin = un bullet.
3. **risks_competition** - Risques + concurrents + signaux Timeline. Un risque = un bullet.
4. **opportunities** - Upsells potentiels, expansion, packaging. Un par bullet.
5. **next_steps** - Actions sales rep. Verbes d'action. Inclut \`next_action\` du scorer IA si fourni.

---

## Exemple de bonne sortie (audience client, FR)

Pour la section \`context\` ci-dessous, la valeur passée à l'outil est une string où chaque bullet est séparé par un VRAI retour à la ligne (caractère newline réel, pas la séquence backslash-n) :

context :
- Jessie (PMO Messika) + Julie/Baptiste (Coachello) - réalignement post-congés
- 3 meetings à caler : acculturation coachs, webinaire onboarding, RH pilotage

need :
- Webinaire onboarding coachés en anglais, entre fin mai et début juillet
- Acculturation coachs animée par DRH Ségolène si possible
- Doc intégration Teams pour IT

risks_competition :
- IT non finalisé, démarrage 25 mai serré
- Coachés internationaux non identifiés (Maëlle/Solène en charge)

opportunities :
- Vidéo KPI 3 min pour éviter une réunion RH supplémentaire

next_steps :
- Jessie envoie doc Messika + planning international
- Coachello prépare checklist paramétrage

Note les bullets : courts, factuels, scannables. Pas de "qui revient de Thaïlande", pas de "responsable du projet (rôle exact non précisé)". Sec et utile.`;

export const meetingRecapTool: Anthropic.Tool = {
  name: "meeting_recap",
  description: "Recap structuré post-meeting (5 sections) dans la langue de sortie imposée.",
  // Strict : sortie conforme garantie (Sonnet 5.5 n'accepte pas le tool_choice forcé).
  strict: true,
  input_schema: {
    type: "object" as const,
    additionalProperties: false,
    properties: {
      context: { type: "string", description: "Section Context - voir prompt système pour la structure exacte selon audience" },
      need: { type: "string", description: "Section Need (besoin prospect / client). Vide autorisé." },
      risks_competition: { type: "string", description: "Section Risks (clients) / Risks + Competition (prospects). Vide autorisé." },
      opportunities: { type: "string", description: "Section Opportunities. Vide autorisé." },
      next_steps: { type: "string", description: "Section Next Steps (for me) - actions concrètes, une par ligne. Vide autorisé." },
    },
    required: ["context", "need", "risks_competition", "opportunities", "next_steps"],
  },
};

export function repairRecap(recap: Partial<MeetingRecap> & { client_need?: string }): MeetingRecap {
  const out: MeetingRecap = {
    context: "",
    need: "",
    risks_competition: "",
    opportunities: "",
    next_steps: "",
  };
  // Backward-compat: tolerate legacy `client_need` field from older rows.
  if (typeof recap.client_need === "string" && !recap.need) {
    out.need = recap.client_need.trim();
  }
  for (const k of RECAP_FIELDS) {
    const v = recap[k];
    if (typeof v === "string") out[k] = v.trim();
  }
  return out;
}

/** Sortie fraîche du modèle : sections en puces "- " (format pas toujours tenu). */
function normalizeRecap(recap: MeetingRecap): MeetingRecap {
  const out = { ...recap };
  for (const k of RECAP_FIELDS) out[k] = out[k] ? normalizeRecapBullets(out[k]) : "";
  return out;
}

type PriorAnalysisRow = {
  meeting_title: string | null;
  meeting_started_at: string | null;
  score_global: number | null;
  meeting_kind: string | null;
  analysis: { summary?: string } | null;
};

type DealScoreSummary = {
  total: number | null;
  reasoning: string | null;
  next_action: string | null;
};

// Pipelines whose label (case-insensitive substring) marks the deal as a
// client account — meetings on these deals skip the coaching analysis and
// get only the Slack recap. Override via env var (CSV) to add new pipelines
// (e.g. "Onboarding") without a code change.
const NON_PROSPECT_PIPELINE_KEYWORDS = (
  process.env.NON_PROSPECT_PIPELINE_LABELS ?? "customer success,passation"
)
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

// Stage labels that mark a deal as won. HubSpot's `hs_is_closed_won` boolean
// is the source of truth, but it can lag on custom pipelines or come back
// missing — so we also check the human-readable stage label as a fallback.
const CLOSED_WON_STAGE_KEYWORDS = ["closed won", "closedwon", "gagné", "gagne", "won"];

/**
 * Decide whether a meeting belongs to a Client (closed-won OR a non-prospect
 * pipeline) or a Prospect. Sans deal : client si la société HubSpot du domaine
 * est cliente (lifecycle "customer"), sinon prospect. Avant le 04/12 un meeting
 * client sans carte (paramétrage d'un programme chez SF Group / Vinci) était
 * analysé comme une vente, grille MEDDIC comprise.
 */
export function resolveAudience(snapshot: DealSnapshot | null, companyLifecycle?: string | null): Audience {
  if (!snapshot) return (companyLifecycle ?? "").toLowerCase() === "customer" ? "client" : "prospect";
  if (snapshot.is_closed_won === true) return "client";
  // Par identifiant d'étape d'abord (bascule du 30/11 : les libellés changent).
  const role = stageRole(snapshot.stage);
  if (role === "won" || role === "customer_success") return "client";
  if (role) return "prospect";
  const stageLabel = (snapshot.stage_label ?? "").trim().toLowerCase();
  if (stageLabel && CLOSED_WON_STAGE_KEYWORDS.some((kw) => stageLabel.includes(kw))) {
    return "client";
  }
  const pipelineLabel = (snapshot.pipeline_label ?? "").trim().toLowerCase();
  if (pipelineLabel && NON_PROSPECT_PIPELINE_KEYWORDS.some((kw) => pipelineLabel.includes(kw))) {
    return "client";
  }
  return "prospect";
}

/**
 * Meetings précédents du deal : titre et date seulement. Leurs résumés
 * ressortaient comme faits du call dans le récap (CMA CGM, 03/12 : programme
 * et effectif d'un meeting de juin).
 */
function renderPriorAnalysesForRecap(rows: PriorAnalysisRow[]): string {
  if (rows.length === 0) return "Aucun meeting Claap précédent analysé sur ce deal.";
  const lines = [`## Meetings précédents sur ce deal (${rows.length}, titres seulement)`];
  for (const r of rows) {
    const date = r.meeting_started_at ? new Date(r.meeting_started_at).toLocaleDateString("fr-FR") : "?";
    lines.push(`- [${date}] ${r.meeting_title ?? "?"} (${r.meeting_kind ?? "?"})`);
  }
  return lines.join("\n");
}

function renderDealScoreForRecap(score: DealScoreSummary | null): string {
  if (!score) return "";
  const parts: string[] = [];
  parts.push(`## Score IA du deal`);
  if (score.total != null) parts.push(`- Total : ${score.total}/100`);
  if (score.reasoning) parts.push(`- Reasoning : ${score.reasoning}`);
  if (score.next_action) parts.push(`- Next action recommandée : ${score.next_action}`);
  return parts.length > 1 ? parts.join("\n") : "";
}

export async function generateMeetingRecap(args: {
  transcript: string;
  audience: Audience;
  dealSnapshot: DealSnapshot | null;
  dealScore: DealScoreSummary | null;
  priorAnalyses: PriorAnalysisRow[];
  meetingTitle: string | null;
  meetingStartedAt: string | null;
  userId: string | null;
  model?: string;
  /** Langue imposée, décidée une fois sur le transcript (voir language.ts). */
  outputLang: OutputLang;
  /** Bloc "Faits du meeting" (lib/sales-coach/meeting-context.ts) : date, participants, qui a parlé. */
  meetingFacts?: string | null;
}): Promise<{ recap: MeetingRecap; usage: { input: number; output: number } }> {
  const model = args.model || DEFAULT_RECAP_MODEL;

  const sections: string[] = [
    `## Meeting à analyser`,
    `- Titre : ${args.meetingTitle ?? "?"}`,
    ...(args.meetingFacts ? [] : [`- Date : ${args.meetingStartedAt ?? "?"}`]),
    `- Audience : ${args.audience === "client" ? "CLIENT (compte existant)" : "PROSPECT (deal en cours)"}`,
  ];
  if (args.meetingFacts) sections.push("", args.meetingFacts);

  if (args.audience === "prospect") {
    const prior = [renderDealContextForPrompt(args.dealSnapshot), renderDealScoreForRecap(args.dealScore), renderPriorAnalysesForRecap(args.priorAnalyses)].filter(Boolean);
    sections.push("", wrapPriorContext(prior.join("\n\n")));
  } else if (args.dealSnapshot) {
    // Client : on garde uniquement l'identité (nom du compte, contacts)
    const known: string[] = [`## Compte client`, `- Nom : ${args.dealSnapshot.name || "?"}`];
    if (args.dealSnapshot.contacts.length > 0) {
      known.push(`- Contacts connus :`);
      for (const c of args.dealSnapshot.contacts) {
        const name = `${c.firstname} ${c.lastname}`.trim() || c.email || "?";
        known.push(`  - ${name}${c.jobtitle ? ` - ${c.jobtitle}` : ""}`);
      }
    }
    sections.push("", wrapPriorContext(known.join("\n")));
  }

  sections.push(
    "",
    `## Transcription du meeting`,
    args.transcript,
    "",
    outputLangDirective(args.outputLang),
  );
  const prompt = sections.join("\n");

  // Même garde-fou que l'analyse coaching (run-analysis.ts) : un recap dans
  // une autre langue que celle imposée est régénéré, puis refusé. Mieux vaut
  // une analyse en erreur (relançable) qu'un recap Slack dans la mauvaise
  // langue.
  const client = anthropicClient({ timeout: 600_000 });
  let retryReminder = "";
  for (let attempt = 1; attempt <= MAX_LANG_ATTEMPTS; attempt++) {
    const message = await client.messages.stream(withForcedTool({
      model,
      max_tokens: 4000,
      system: MEETING_RECAP_SYSTEM_PROMPT,
      messages: [{ role: "user", content: prompt + retryReminder }],
      tools: [meetingRecapTool],
    }, "meeting_recap")).finalMessage();

    logUsage(args.userId, model, message.usage.input_tokens, message.usage.output_tokens, "sales_coach_recap");

    // Sortie coupée : les dernières sections manqueraient sans que rien ne le dise.
    if (message.stop_reason === "max_tokens") {
      console.warn(`[meeting-recap] output truncated by ${model} (attempt ${attempt}/${MAX_LANG_ATTEMPTS}), retrying`);
      continue;
    }
    const toolBlock = message.content.find((b) => b.type === "tool_use");
    // tool_choice auto (Sonnet 5.5) : l'appel d'outil n'est pas garanti, on relance.
    if (!toolBlock || !("input" in toolBlock)) {
      console.warn(`[meeting-recap] no tool call from ${model} (attempt ${attempt}/${MAX_LANG_ATTEMPTS}), retrying`);
      continue;
    }

    const recap = normalizeRecap(repairRecap(toolBlock.input as Partial<MeetingRecap>));
    const wrongLang = findLangMismatch(RECAP_FIELDS.map((k) => recap[k]), args.outputLang);
    if (!wrongLang) {
      return {
        recap,
        usage: { input: message.usage.input_tokens, output: message.usage.output_tokens },
      };
    }
    console.warn(
      `[meeting-recap] recap not in ${args.outputLang} (attempt ${attempt}/${MAX_LANG_ATTEMPTS}): "${wrongLang.slice(0, 120)}"`,
    );
    retryReminder = `\n\n${outputLangRetryReminder(args.outputLang)}`;
  }
  throw new Error(
    `Meeting recap kept coming back truncated or in the wrong language (expected ${outputLangName(args.outputLang)}) after ${MAX_LANG_ATTEMPTS} attempts. Re-run the analysis.`,
  );
}

/* ─────────────────────────────────────────────────────────────────────── */
/*  Slack rendering                                                         */
/* ─────────────────────────────────────────────────────────────────────── */

function formatRecapMessage(args: {
  audience: Audience;
  lang: "fr" | "en";
  companyName: string;
  stageDisplay: string | null;
  ownerName: string | null;
  meetingTitle: string;
  meetingStartedAt: string | null;
  participantsLabel: string | null;
  recap: MeetingRecap;
  dealId: string | null;
  appUrl: string;
  /** Bloc score du deal (prospects), inséré sous le sous-titre. */
  dealScoreLines?: string[];
  /** Champs HubSpot remplis par ce call (lib/sales-coach/call-publish.ts). */
  hubspotUpdated?: string[];
}): string {
  const { audience, lang, companyName, stageDisplay, ownerName, meetingTitle, meetingStartedAt, participantsLabel, recap, dealId, appUrl, dealScoreLines, hubspotUpdated } = args;
  const isClient = audience === "client";

  // Labels localisés sur la langue du recap (lui-même calé sur la langue du
  // transcript). Meeting FR -> message FR, meeting EN -> message EN.
  const t = lang === "fr"
    ? {
        meetingOn: "Meeting du",
        rundownWith: (who: string) => `Voici un résumé rapide de mon meeting avec ${who} (${companyName}).`,
        rundownTeam: `Voici un résumé rapide de mon meeting avec l'équipe de ${companyName}.`,
        context: "Contexte",
        need: isClient ? "Besoin client" : "Besoin prospect",
        risks: isClient ? "Risques" : "Risques / Concurrence",
        opportunities: "Opportunités",
        nextSteps: "Prochaines étapes (pour moi)",
        hubspotUpdated: "HubSpot mis à jour :",
        openDeal: "Ouvrir le deal dans CoachelloHQ →",
      }
    : {
        meetingOn: "Meeting on",
        rundownWith: (who: string) => `Here's a quick rundown of my meeting with ${who} from ${companyName}.`,
        rundownTeam: `Here's a quick rundown of my meeting with the team at ${companyName}.`,
        context: "Context",
        need: isClient ? "Client Need" : "Prospect Need",
        // Clients don't have "competition" — they're already customers. Only
        // risks (churn signals, internal blockers).
        risks: isClient ? "Risks" : "Risks / Competition",
        opportunities: "Opportunities",
        nextSteps: "Next Steps (for me)",
        hubspotUpdated: "HubSpot updated:",
        openDeal: "Open deal in CoachelloHQ →",
      };

  const headerParts: string[] = [`:office: *${companyName}*`];
  if (stageDisplay) headerParts.push(`_${stageDisplay}_`);
  if (ownerName) headerParts.push(ownerName);

  const dateStr = meetingStartedAt
    ? new Date(meetingStartedAt).toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric" })
    : null;
  const subtitleParts: string[] = [];
  if (dateStr) subtitleParts.push(`${t.meetingOn} ${dateStr}`);
  if (meetingTitle) subtitleParts.push(`"${meetingTitle}"`);

  const lines: string[] = [
    headerParts.join("  ·  "),
  ];
  if (subtitleParts.length > 0) lines.push(subtitleParts.join(" · "));
  if (dealScoreLines && dealScoreLines.length > 0) lines.push(``, ...dealScoreLines);

  if (hubspotUpdated && hubspotUpdated.length > 0) lines.push(``, `:pencil2: *${t.hubspotUpdated}* ${hubspotUpdated.join(", ")}`);

  lines.push(``, participantsLabel ? t.rundownWith(participantsLabel) : t.rundownTeam);

  const bullets: Array<{ label: string; value: string }> = [
    { label: t.context, value: recap.context },
    { label: t.need, value: recap.need },
    { label: t.risks, value: recap.risks_competition },
    { label: t.opportunities, value: recap.opportunities },
    { label: t.nextSteps, value: recap.next_steps },
  ];

  for (const b of bullets) {
    if (!b.value || !b.value.trim()) continue;
    lines.push(``, `• *${b.label}:*\n${b.value.trim()}`);
  }

  if (audience === "prospect" && dealId && appUrl) {
    lines.push(``, `<${appUrl}/deals?dealId=${encodeURIComponent(dealId)}|${t.openDeal}>`);
  }

  return lines.join("\n");
}

// ─── Score du deal en tête du récap (BANT) ──────────────────────────────────

/** Score du call passé par l'analyse : celui de ce meeting, pas la ligne deal_scores. */
export interface RecapDealScore {
  bant: BantScore;
  kuna: KunaEntry[];
  /** Une ligne par lettre (bant_notes de l'IA, langue des échanges). */
  notes: Record<string, string>;
  /** Score BANT avant ce call (null si inconnu ou ancien score v1). */
  previousTotal: number | null;
  /** Rapprochement incertain : le score attend la confirmation du deal. */
  pending: boolean;
}

const LEVEL_EMOJI: Record<BantLevel, string> = {
  strong: ":large_green_circle:",
  partial: ":large_yellow_circle:",
  weak: ":red_circle:",
};

// Coupe à la fin d'un mot : une ligne par lettre doit rester lisible dans Slack.
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max * 0.6)).replace(/[\s,;.:]+$/, "")}…`;
}

export function formatDealScoreBlock(score: RecapDealScore, lang: "fr" | "en"): string[] {
  const { bant } = score;
  const t = lang === "fr"
    ? {
        title: "Score du deal",
        unchanged: "inchangé depuis le dernier call",
        pending: "Score proposé : appliqué après ta confirmation du deal.",
        reach: "Pour passer en",
        capped: "Plafonné à 79 : aucune lettre ne doit être sous 13/25 pour passer en Qualified.",
      }
    : {
        title: "Deal score",
        unchanged: "unchanged since the last call",
        pending: "Proposed score: applied once you confirm the deal.",
        reach: "To reach",
        capped: "Capped at 79: no letter may be under 13/25 to reach Qualified.",
      };
  const delta = score.previousTotal === null
    ? ""
    : score.previousTotal === bant.total
      ? ` _(${t.unchanged})_`
      : ` (${score.previousTotal} → ${bant.total})`;
  // Typographie : espace avant les deux-points en français seulement.
  const colon = lang === "fr" ? " :" : ":";
  const lines = [`:bar_chart: *${t.title}${colon} ${bant.total}/100 · ${SCORE_BAND_DISPLAY[bant.band]}*${delta}`];
  if (score.pending) lines.push(`_${t.pending}_`);
  for (const p of bant.pillars) {
    // Repli sans note de l'IA : l'état de chaque critère, en clair.
    const note = clip(score.notes[p.key]?.trim() ?? "", 120)
      || p.criteria.map((c) => `${c.label} ${criterionEvidenceText(c).toLowerCase()}`).join(", ");
    lines.push(`${LEVEL_EMOJI[p.level]} *${p.label} ${p.earned}/${p.max}* · ${note}`);
  }
  const gap = nextBandGap(score.kuna);
  if (gap.target && gap.threshold !== null && gap.steps.length > 0) {
    const steps = gap.steps.map((st) => `${CRITERION_GOALS[lang][st.key] ?? st.label} (+${st.gain})`).join(", ");
    lines.push(`:dart: *${t.reach} ${SCORE_BAND_LABELS[gap.target]} (${gap.threshold})${colon}* ${steps}`);
  }
  if (bant.capped) lines.push(`:lock: ${t.capped}`);
  return lines;
}

function buildParticipantsLabel(snapshot: DealSnapshot | null, meetingAttendees: string[] | null): string | null {
  // Les invités externes du meeting d'abord : les contacts HubSpot de la carte
  // ne sont pas forcément dans le call (MET Group, 04/12 : "my meeting with
  // Cindy RENAUD", absente, alors que Zita Erős était là).
  if (meetingAttendees && meetingAttendees.length > 0) {
    return formatList(meetingAttendees.slice(0, 3));
  }
  if (snapshot && snapshot.contacts.length > 0) {
    const names = snapshot.contacts
      .map((c) => `${c.firstname} ${c.lastname}`.trim() || c.email)
      .filter((n) => !!n)
      .slice(0, 3);
    if (names.length > 0) return formatList(names);
  }
  return null;
}

function formatList(items: string[]): string {
  if (items.length === 0) return "";
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

export async function sendMeetingRecapSlack(
  db: SupabaseClient,
  analysisId: string,
  opts: { dealScore?: RecapDealScore | null; hubspotUpdated?: string[] } = {},
): Promise<{ ok: boolean; error?: string; destination?: string }> {
  const { data: row } = await db
    .from("sales_coach_analyses")
    .select(
      "id, hubspot_deal_id, claap_recording_id, recorder_email, meeting_title, meeting_started_at, deal_snapshot, meeting_recap, audience, participants, meeting_recap_slack_sent_at, transcript_text",
    )
    .eq("id", analysisId)
    .single();

  if (!row) return { ok: false, error: "Analysis not found" };
  if (row.meeting_recap_slack_sent_at) {
    return { ok: true, destination: "already_sent" };
  }
  if (!row.meeting_recap) return { ok: false, error: "meeting_recap missing" };

  const snapshot = (row.deal_snapshot as DealSnapshot | null) ?? null;
  const audience = (row.audience as Audience | null) ?? resolveAudience(snapshot);

  // Header bits — prefer the deal name, fall back to the associated company
  // name, then to the company hint extracted from the meeting title (e.g.
  // "Messika & Coachello" → "Messika"). Never expose the raw HubSpot deal id
  // as a user-facing label.
  const titleHint = extractTitleSearchHint(row.meeting_title, row.recorder_email ?? "");
  const companyName =
    snapshot?.name?.trim() ||
    snapshot?.company?.name?.trim() ||
    titleHint ||
    "ce deal";
  const stageDisplay = snapshot?.is_closed_won === true
    ? "Closed Won"
    : snapshot?.stage_label?.trim() || null;
  const ownerName = snapshot?.owner_name?.trim() || null;

  // Invités externes du meeting Claap (hors Coachello, hors absents déclarés),
  // à défaut les contacts HubSpot de la carte.
  const meetingAttendees = Array.isArray(row.participants)
    ? (row.participants as Array<{ name?: string | null; email?: string | null; attended?: boolean | null }>)
        .filter((p) => p?.attended !== false && !(p?.email ?? "").toLowerCase().endsWith("@coachello.io"))
        .map((p) => p?.name?.trim() || p?.email?.trim() || "")
        .filter((s) => !!s)
    : null;
  const participantsLabel = buildParticipantsLabel(snapshot, meetingAttendees);

  const appUrl = (process.env.NEXT_PUBLIC_APP_URL || process.env.URL || "").replace(/\/$/, "");

  // Titre, header forward et labels dans la langue du recap. Elle est
  // recalculée sur le transcript, exactement comme à la génération (le recap
  // a été validé dans cette langue) ; repli sur le contenu pour les lignes
  // sans transcript stocké.
  const recap = row.meeting_recap as MeetingRecap;
  const lang = detectOutputLang(
    (row.transcript_text as string | null) ||
      [recap.context, recap.need, recap.risks_competition, recap.opportunities, recap.next_steps]
        .filter(Boolean)
        .join(" "),
  );

  const body = formatRecapMessage({
    audience,
    lang,
    companyName,
    stageDisplay,
    ownerName,
    meetingTitle: row.meeting_title ?? "Meeting",
    meetingStartedAt: row.meeting_started_at,
    participantsLabel,
    recap,
    dealId: row.hubspot_deal_id,
    appUrl,
    // Score de ce call en tête (prospects) ; pas de score calculé = pas de bloc.
    dealScoreLines: audience === "prospect" && opts.dealScore ? formatDealScoreBlock(opts.dealScore, lang) : undefined,
    hubspotUpdated: opts.hubspotUpdated,
  });

  // Header "modifie et envoie dans #X" — toujours présent dans le corps du
  // recap (mode test + mode prod), audience-conditional. Le commercial copie
  // le message, le retouche, et le forward dans le channel cible lui-même.
  // Pas de post automatique dans les channels.
  const recapTitle = lang === "fr" ? "RÉCAP MEETING" : "RECAP MEETING";
  const forwardHeader = formatForwardChannelHeader(audience, lang);
  const titledBody = forwardHeader
    ? `:clipboard: *${recapTitle}*\n${forwardHeader}\n\n${body}`
    : `:clipboard: *${recapTitle}*\n\n${body}`;

  // Résout les participants Coachello du meeting Claap (= cibles en mode
  // prod, et liste affichée dans le header test en mode test).
  const meetingParticipants: MeetingRecipient[] = row.claap_recording_id
    ? await resolveMeetingParticipantRecipients(
        row.claap_recording_id,
        row.recorder_email,
      ).catch((e) => {
        console.warn(`[meeting-recap/${analysisId}] participant resolution failed:`, e);
        return [] as MeetingRecipient[];
      })
    : [];

  const mode = process.env.SLACK_MODE === "prod" ? "prod" : "test";

  // Cibles prod = participants Coachello internes du meeting uniquement.
  // L'owner HubSpot du deal n'est plus ajouté : si la personne n'était pas
  // dans le call, elle ne reçoit pas le recap.
  const prodRecipients = dedupeRecipients([...meetingParticipants]);

  let recipients: MeetingRecipient[];
  let isFallback = false;

  if (mode === "test") {
    const arthur = await findArthurFallbackRecipient();
    if (!arthur) {
      return { ok: false, error: `Slack user "${process.env.CLAAP_NOTE_SLACK_TEST_USER ?? "Arthur Czernichow"}" not found (mode=test)` };
    }
    recipients = [arthur];
  } else if (prodRecipients.length > 0) {
    recipients = prodRecipients;
  } else {
    const arthur = await findArthurFallbackRecipient();
    if (!arthur) {
      return { ok: false, error: "No Coachello participants in meeting and fallback user not found" };
    }
    recipients = [arthur];
    isFallback = true;
    console.warn(`[meeting-recap/${analysisId}] no Coachello participant detected — falling back to Arthur`);
  }

  // En mode test uniquement : préfixe le message avec le header qui explicite
  // à qui le DM serait parti en mode prod (et dans quel channel le commercial
  // devrait forwarder).
  const text = mode === "test"
    ? `${formatTestModeHeader({
        theoreticalRecipientEmails: isFallback ? [] : prodRecipients.map((r) => r.email),
        audience,
        kind: "recap",
      })}\n\n${titledBody}`
    : titledBody;

  let firstChannelId: string | null = null;
  let firstTs: string | null = null;
  let firstPermalink: string | null = null;
  let sentCount = 0;
  const failures: string[] = [];

  for (const r of recipients) {
    try {
      const { channelId, ts } = await dmRecipient(r.memberId, text);
      sentCount++;
      console.log(`[meeting-recap/${analysisId}] recap sent to ${r.email} (${r.memberId}, audience=${audience})`);
      if (!firstChannelId) {
        firstChannelId = channelId;
        firstTs = ts;
        if (ts) {
          // Best-effort permalink pour la vue Recaps. Sur le premier envoi
          // suffit — c'est juste un deep-link de référence.
          try {
            const linkRes = await fetch(
              `https://slack.com/api/chat.getPermalink?channel=${encodeURIComponent(channelId)}&message_ts=${encodeURIComponent(ts)}`,
              { headers: { Authorization: `Bearer ${process.env.SLACK_BOT_TOKEN}` } },
            );
            const linkData = (await linkRes.json()) as { ok?: boolean; permalink?: string };
            if (linkData.ok && linkData.permalink) firstPermalink = linkData.permalink;
          } catch { /* permalink optional */ }
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      failures.push(`${r.email}: ${msg}`);
      console.warn(`[meeting-recap/${analysisId}] recap send failed for ${r.email}:`, msg);
    }
  }

  if (sentCount === 0) {
    return { ok: false, error: `All recipients failed: ${failures.join("; ")}` };
  }

  await db
    .from("sales_coach_analyses")
    .update({
      meeting_recap_slack_sent_at: new Date().toISOString(),
      meeting_recap_slack_text: text,
      meeting_recap_slack_ts: firstTs,
      meeting_recap_slack_channel: firstChannelId,
      meeting_recap_slack_permalink: firstPermalink,
      meeting_recap_slack_recipients: recipients.map((r) => r.email),
    })
    .eq("id", analysisId);

  const destinationLabel = `DM(${recipients.map((r) => r.email).join(", ")})${isFallback ? " [fallback]" : ""}`;
  console.log(`[meeting-recap/${analysisId}] sent (${sentCount} recipients, audience=${audience}, mode=${mode})`);
  return { ok: true, destination: destinationLabel };
}

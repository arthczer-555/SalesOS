// Score de qualification des deals : BANT calculé en code (décision du
// 30/11/2026). L'IA relève la preuve de chaque critère KUNA (statut + base) et
// lib/deals/bant.ts additionne : 4 lettres sur 25, total sur 100, seuils du
// workflow HubSpot [PIPE] 01 (40 / 60 / 80). Remplace le score v1 où l'IA
// notait elle-même 7 dimensions.

import type Anthropic from "@anthropic-ai/sdk";
import { db } from "./db";
import { logUsage } from "./log-usage";
import { NO_EM_DASH_RULE, stripEmDashes } from "@/lib/no-em-dash";
import { OFFER_TYPES, offerTypesFromHubspot } from "@/lib/leads/origin";
import { anthropicClient } from "@/lib/anthropic-client";
import { noExtendedThinking, textOf } from "@/lib/models/compat";
import {
  countScoredKunaEntries,
  flattenNextMove,
  reconcileKunaWithCommittee,
  sanitizeCommittee,
  sanitizeGoLiveDate,
  sanitizeKuna,
  sanitizeNextMove,
  type DealCommittee,
  type KunaEntry,
  type NextMove,
} from "@/lib/deals/kuna";
import { COMMITTEE_METHOD_PROMPT, KUNA_METHOD_PROMPT } from "@/lib/deals/kuna-method";
import {
  BANT_SCORED_KEYS,
  bantComponents,
  computeBantScore,
  scoreBand,
  SCORE_BAND_DISPLAY,
  type BantKey,
  type BantScore,
  type ScoreBand,
} from "@/lib/deals/bant";
import { stageDef, type StageRole } from "@/lib/hubspot/pipeline-model";
import {
  companyFromDealName,
  fetchDealCompany,
  fetchDealSlackMentions,
  fetchEngagementPreviews,
  fetchSalesCoachRecaps,
  slackDay,
} from "@/lib/deals/context-sources";

export const DEFAULT_SCORE_MODEL = "claude-haiku-4-5-20251001";

/** Marqueur du modèle de score (deal_scores.score_model, deal_score_history.score_model). */
export const SCORE_MODEL = "bant";

export interface ScoreComponent {
  /** Lettre BANT (budget | authority | need | timeline) ; absent sur un ancien score v1. */
  key?: string;
  name: string;
  earned: number;
  max: number;
  filled: boolean;
  /** Ce qu'on sait sur la lettre, une ligne écrite par l'IA (explication seulement). */
  note?: string;
}

export interface DealScore {
  total: number;
  components: ScoreComponent[];
  reliability: 0 | 1 | 2 | 3 | 4 | 5;
}

export const KEY_EVENT_TYPES = [
  "devis",
  "contrat",
  "echange_important",
  "objection",
  "relance",
  "decision",
  "reunion",
  "autre",
] as const;
export type DealKeyEventType = (typeof KEY_EVENT_TYPES)[number];
export interface DealKeyEvent {
  date: string;
  label: string;
  type: DealKeyEventType;
  description: string;
}

// ─── UI helpers ───────────────────────────────────────────────────────────────

// Couleurs par bande (fond clair + texte foncé pour le contraste).
const BAND_TONE: Record<ScoreBand, { color: string; bg: string; text: string }> = {
  qualified: { color: "#16a34a", bg: "#dcfce7", text: "#166534" },
  high: { color: "#65a30d", bg: "#ecfccb", text: "#3f6212" },
  medium: { color: "#ea580c", bg: "#ffedd5", text: "#9a3412" },
  low: { color: "#dc2626", bg: "#fee2e2", text: "#b91c1c" },
};

/** Libellé et couleurs d'un score : la bande HubSpot (Opportunity low / medium / high, Qualified opportunity). */
export function scoreBadge(total: number): { band: ScoreBand; label: string; color: string; bg: string; text: string } {
  const band = scoreBand(total);
  return { band, label: SCORE_BAND_DISPLAY[band], ...BAND_TONE[band] };
}

export function reliabilityLabel(n: number): string {
  if (n >= 5) return "Reliable";
  if (n >= 3) return "Partial";
  if (n >= 1) return "Incomplete";
  return "Not scored";
}

export function reliabilityColor(n: number): string {
  if (n >= 5) return "#16a34a";
  if (n >= 3) return "#ca8a04";
  if (n >= 1) return "#ea580c";
  return "#9ca3af";
}

export function healthIndicator(closeDateMs: number | null, lastContactedMs: number | null): "green" | "yellow" | "red" {
  const now = Date.now();
  const daysSinceContact = lastContactedMs ? (now - lastContactedMs) / 864e5 : 999;
  const daysToClose = closeDateMs ? (closeDateMs - now) / 864e5 : 999;

  if (closeDateMs && closeDateMs < now) return "red";
  if (daysSinceContact > 14) return "red";
  if (daysToClose <= 14 || daysSinceContact > 7) return "yellow";
  return "green";
}

/* ─────────────────────────────────────────────────────────────────────── */
/*  scoreOneDeal — AI-based scoring, kept here (and not in the API route)   */
/*  so Netlify Functions bundling doesn't drag in `next/server`.            */
/* ─────────────────────────────────────────────────────────────────────── */

async function hubspot(path: string, method = "GET", body?: unknown) {
  const res = await fetch(`https://api.hubapi.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.HUBSPOT_ACCESS_TOKEN}`,
      "Content-Type": "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`HubSpot ${res.status}: ${text.slice(0, 200)}`);
  }
  return res.json();
}

// Étape du deal décrite par son rôle (identifiant HubSpot, pas le libellé que
// Gaëlle renomme) : le KUNA en a besoin pour distinguer N (bloquant à ce stade)
// de U. Ni libellé ni probabilité : le score ne doit pas se nourrir de la
// colonne où il range lui-même la carte.
const STAGE_ROLE_PROMPT: Record<StageRole, string> = {
  r1_scheduled: "R1 planifié (premier meeting pas encore tenu)",
  scoping: "Scoping (R1 tenu, qualification en cours)",
  opportunity: "Opportunité en qualification (pipeline Prospection)",
  qualified: "Opportunité qualifiée (pipeline Sales)",
  business_case: "Business case et parties prenantes en validation (pipeline Sales)",
  proposal: "Proposition envoyée, négociation (pipeline Sales)",
  negotiation: "Négociation avec le décideur (pipeline Sales)",
  contracting: "Contractualisation (pipeline Sales)",
  nurture: "En nurturing",
  customer_success: "Client (Customer Success)",
  won: "Gagné",
  lost: "Perdu",
};

export type ScoreOneDealResult = DealScore & {
  /** Détail du score BANT (lettres, critères, verrou), recalculable depuis kuna. */
  bant: BantScore;
  reasoning: string;
  next_action: string;
  next_move: NextMove | null;
  qualification: Record<string, string | null>;
  key_events: DealKeyEvent[];
  kuna: KunaEntry[];
  committee: DealCommittee | null;
  go_live_date: string | null;
};

/**
 * Requête de scoring prête à envoyer, en appel direct (scoreOneDeal) ou dans un
 * lot de la Batch API (lib/deals/score-batch.ts), et ce qu'il faut garder pour
 * lire la réponse.
 */
export interface DealScoringRequest {
  params: Anthropic.MessageCreateParamsNonStreaming;
  /** Contexte disponible (0 à 5), recopié dans le score. */
  reliability: 0 | 1 | 2 | 3 | 4 | 5;
  /** Recherche Slack en échec (ex. ratelimited) : le contexte le dit au modèle. */
  slackError: string | null;
}

export async function scoreOneDeal(dealId: string, userId: string | null, claudeModel = DEFAULT_SCORE_MODEL, enableCache = false): Promise<ScoreOneDealResult> {
  const req = await buildDealScoringRequest(dealId, claudeModel, enableCache);
  const message = await anthropicClient().messages.create(req.params);
  logUsage(userId, claudeModel, message.usage.input_tokens, message.usage.output_tokens, "deals_score", {
    read: message.usage.cache_read_input_tokens,
    write: message.usage.cache_creation_input_tokens,
  });
  return parseDealScoringMessage(message, req.reliability);
}

/** Rassemble le contexte du deal (HubSpot, Claap, Slack, KUNA précédent) et construit la requête de scoring. */
export async function buildDealScoringRequest(dealId: string, claudeModel = DEFAULT_SCORE_MODEL, enableCache = false): Promise<DealScoringRequest> {
  const DEAL_PROPS = [
    "dealname", "dealstage", "amount", "closedate", "description",
    "notes_last_contacted", "hs_lastmodifieddate", "createdate",
    // Custom qualification fields (may or may not be filled)
    "authority_status", "budget_status", "decision_timeline", "business_need_level", "strategic_fit",
    // Offre cochée (AI Roleplay / Human Coaching) : sert au topo si les échanges ne la disent pas.
    "type_offre",
  ];

  const [dealData, contactAssoc, engagementAssoc, companyRes, previousRes] = await Promise.allSettled([
    hubspot(`/crm/v3/objects/deals/${dealId}?properties=${DEAL_PROPS.join(",")}`),
    hubspot(`/crm/v3/objects/deals/${dealId}/associations/contacts`),
    hubspot(`/crm/v3/objects/deals/${dealId}/associations/engagements`),
    fetchDealCompany(dealId, null),
    // KUNA précédent : le modèle revérifie chaque K au lieu de repartir de zéro
    // (un critère qui oscille ferait bouger la carte sans fait nouveau).
    db.from("deal_scores").select("kuna").eq("deal_id", dealId).maybeSingle(),
  ]);

  const p = dealData.status === "fulfilled" ? (dealData.value?.properties ?? {}) : {};
  const company = companyRes.status === "fulfilled" ? companyRes.value : { id: null, name: "" };
  const companyName = company.name || companyFromDealName(p.dealname);

  // Comptes-rendus des meetings Claap analysés (Sales Coach, deal ou company) :
  // plus riches que les notes HubSpot pour qualifier le KUNA et le committee.
  // Slack : conversations internes des 90 derniers jours qui citent l'entreprise.
  const [claapRes, slackRes] = await Promise.allSettled([
    fetchSalesCoachRecaps(dealId, { companyId: company.id, limit: 5 }),
    fetchDealSlackMentions(companyName, { days: 90, count: 15, textChars: 400 }),
  ]);
  const role = stageDef(p.dealstage)?.role ?? null;
  const stagePrompt = role ? STAGE_ROLE_PROMPT[role] : "inconnue";
  const previousKuna = previousRes.status === "fulfilled" && !previousRes.value.error
    ? sanitizeKuna((previousRes.value.data as { kuna?: unknown } | null)?.kuna)
    : null;

  // Contacts
  let contactLines = "";
  if (contactAssoc.status === "fulfilled") {
    // 10 contacts max : assez pour cartographier le buying committee.
    const ids: string[] = (contactAssoc.value?.results ?? []).slice(0, 10).map((r: { id: string }) => r.id);
    if (ids.length > 0) {
      const details = await Promise.allSettled(
        ids.map((cid) => hubspot(`/crm/v3/objects/contacts/${cid}?properties=firstname,lastname,jobtitle,email`))
      );
      contactLines = details
        .filter((c) => c.status === "fulfilled")
        .map((c) => {
          const cp = (c as PromiseFulfilledResult<{ properties: Record<string, string> }>).value.properties;
          const email = cp.email ? ` <${cp.email}>` : "";
          return `${cp.firstname ?? ""} ${cp.lastname ?? ""} - ${cp.jobtitle ?? "?"}${email}`.trim();
        })
        .join(", ");
    }
  }

  // Engagements : aperçus des 100 plus récents (découpés par lots de 100, cf.
  // fetchEngagementPreviews) + corps complets des 10 derniers meetings et calls.
  let engagementLines = "";
  if (engagementAssoc.status === "fulfilled") {
    const allIds: string[] = (engagementAssoc.value?.results ?? []).map((r: { id: string }) => r.id);
    if (allIds.length > 0) {
      try {
        const recent = [{ propertyName: "hs_timestamp", direction: "DESCENDING" }];
        const [batchRes, meetingsRes, callsRes] = await Promise.allSettled([
          fetchEngagementPreviews(allIds),
          hubspot("/crm/v3/objects/meetings/search", "POST", {
            filterGroups: [{ filters: [{ propertyName: "associations.deal", operator: "EQ", value: dealId }] }],
            properties: ["hs_meeting_title", "hs_meeting_body", "hs_timestamp", "hs_meeting_outcome"],
            sorts: recent,
            limit: 10,
          }),
          hubspot("/crm/v3/objects/calls/search", "POST", {
            filterGroups: [{ filters: [{ propertyName: "associations.deal", operator: "EQ", value: dealId }] }],
            properties: ["hs_call_title", "hs_call_body", "hs_timestamp", "hs_call_disposition"],
            sorts: recent,
            limit: 10,
          }),
        ]);
        if (batchRes.status === "rejected") {
          console.warn(`[deal-scoring/${dealId}] engagements non lus :`, batchRes.reason instanceof Error ? batchRes.reason.message : batchRes.reason);
        }

        const engLines = batchRes.status === "fulfilled"
          ? batchRes.value.map((e) => `[${e.type} ${e.createdAt ? new Date(e.createdAt).toLocaleDateString("fr-FR") : ""}] ${e.body}`)
          : [];

        const meetingLines = meetingsRes.status === "fulfilled"
          ? (meetingsRes.value.results ?? [])
            .map((m: { properties: Record<string, string> }) => {
              const mp = m.properties ?? {};
              const date = mp.hs_timestamp ? new Date(mp.hs_timestamp).toLocaleDateString("fr-FR") : "";
              const title = mp.hs_meeting_title ?? "Réunion";
              const body = (mp.hs_meeting_body ?? "").slice(0, 1500);
              return body ? `[MEETING ${date}] ${title}\n${body}` : "";
            })
            .filter(Boolean)
          : [];

        const callLines = callsRes.status === "fulfilled"
          ? (callsRes.value.results ?? [])
            .map((c: { properties: Record<string, string> }) => {
              const cp = c.properties ?? {};
              const date = cp.hs_timestamp ? new Date(cp.hs_timestamp).toLocaleDateString("fr-FR") : "";
              const title = cp.hs_call_title ?? "Appel";
              const body = (cp.hs_call_body ?? "").slice(0, 1500);
              return body ? `[CALL ${date}] ${title}\n${body}` : "";
            })
            .filter(Boolean)
          : [];

        engagementLines = [...meetingLines, ...callLines, ...engLines].join("\n\n");
      } catch {
        // fallback: skip engagements if batch fails
      }
    }
  }

  // CRM qualification fields
  const crmFields = [
    p.authority_status ? `authority_status = "${p.authority_status}"` : null,
    p.budget_status ? `budget_status = "${p.budget_status}"` : null,
    p.decision_timeline ? `decision_timeline = "${p.decision_timeline}"` : null,
    p.business_need_level ? `business_need_level = "${p.business_need_level}"` : null,
    p.strategic_fit ? `strategic_fit = "${p.strategic_fit}"` : null,
  ].filter(Boolean);

  const dealAge = p.createdate ? Math.floor((Date.now() - new Date(p.createdate).getTime()) / 864e5) : null;
  const offers = offerTypesFromHubspot(p.type_offre).map((o) => OFFER_TYPES.find((t) => t.value === o)?.label ?? o);

  // Meetings Claap : résumé structuré + participants, tronqués pour le budget tokens.
  const claapRows = claapRes.status === "fulfilled" ? claapRes.value : [];
  const claapLines = claapRows
    .map((m) => {
      const date = m.meeting_started_at ? new Date(m.meeting_started_at).toLocaleDateString("fr-FR") : "";
      const recap = m.meeting_recap
        ? Object.entries(m.meeting_recap)
            .filter(([, v]) => typeof v === "string" && v.trim())
            .map(([k, v]) => `${k}: ${v}`)
            .join("\n")
        : "";
      const who = (m.participants ?? [])
        .map((x) => x.name || x.email)
        .filter(Boolean)
        .join(", ");
      if (!recap) return "";
      return `[CLAAP ${date}] ${m.meeting_title ?? "Meeting"}${who ? ` (participants : ${who})` : ""}\n${recap.slice(0, 1500)}`;
    })
    .filter(Boolean)
    .join("\n\n");

  // Slack : on dit explicitement quand la recherche a échoué, pour que l'IA ne
  // lise pas "aucune conversation" comme un signal.
  const slack = slackRes.status === "fulfilled" ? slackRes.value : { messages: [], error: "search failed" };
  const slackBlock = slack.messages.length > 0
    ? `\nConversations Slack internes citant ${companyName} (90 derniers jours) :\n${slack.messages
        .map((m) => `[#${m.channel} ${slackDay(m.timestamp)}] ${m.text}`)
        .join("\n")}`
    : slack.error && slack.error !== "no company name"
      ? "\nSlack interne : indisponible (recherche en échec), n'en tire aucune conclusion."
      : null;

  const context = [
    `Date du jour : ${new Date().toLocaleDateString("fr-FR")}`,
    `Deal : ${p.dealname ?? "?"} | Étape : ${stagePrompt}`,
    `Montant : ${p.amount ? `${parseFloat(p.amount).toLocaleString("fr-FR")}€` : "non renseigné"}`,
    `Clôture : ${p.closedate ? new Date(p.closedate).toLocaleDateString("fr-FR") : "non renseignée"}`,
    dealAge !== null ? `Âge du deal : ${dealAge} jours` : null,
    `Offre cochée dans HubSpot (type_offre) : ${offers.length ? offers.join(" + ") : "non renseignée"}`,
    p.description ? `Description : ${p.description}` : null,
    crmFields.length > 0 ? `\nChamps CRM renseignés :\n${crmFields.join("\n")}` : "Champs CRM de qualification : aucun renseigné",
    contactLines ? `Contacts : ${contactLines}` : "Contacts : aucun",
    engagementLines ? `\nÉchanges récents :\n${engagementLines}` : "Échanges : aucun enregistré",
    claapLines ? `\nMeetings Claap analysés :\n${claapLines}` : null,
    slackBlock,
    previousKuna
      ? `\nKUNA précédent (à revérifier, pas à recopier) :\n${previousKuna
          .map((e) => `- ${e.key} = ${e.status}${e.basis ? ` (${e.basis}${e.confidence ? `, confidence ${e.confidence}` : ""})` : ""}${e.source ? ` [${e.source}]` : ""}${e.evidence ? ` : ${e.evidence.slice(0, 200)}` : ""}`)
          .join("\n")}`
      : null,
  ].filter(Boolean).join("\n");

  const systemPrompt = `Tu es un expert en vente B2B pour Coachello (coaching professionnel).
Tu qualifies le deal ci-dessous : tu relèves CE QUE L'ON SAIT, critère par critère, avec la preuve. Tu ne donnes AUCUNE note : le score (BANT, sur 100) est calculé par le code à partir de tes statuts KUNA, et il range la carte dans une colonne HubSpot. Un "K" sans preuve fausse donc la colonne de la carte : sois factuel, en cas de doute choisis "A".

=== SOURCES ===
1. **Champs CRM** : valeurs saisies dans HubSpot (peuvent être absentes). Un champ CRM non corroboré par un échange = "A" basis "internal".
2. **Conversations** : emails, meetings, calls, notes associés au deal, et récaps des meetings Claap. Ce sont les seules sources possibles d'un "K" ou d'un "A" basis "prospect".
3. **Slack interne** (si présent) : conversations de l'équipe Coachello qui citent l'entreprise. Contexte précieux (blocages, avancement, ressenti de l'AE), mais ce ne sont PAS des échanges avec le prospect : jamais source d'un "K" ni d'un "A" basis "prospect".
Croise TOUJOURS les champs CRM et les conversations. Si les conversations contredisent un champ CRM ou l'étape du deal, signale-le dans reasoning.crm_alert.

${KUNA_METHOD_PROMPT}

Pour chaque dimension :
- evidence : ce qu'on sait réellement, 1-2 phrases factuelles (ou "Aucun signal." si rien). Pour un "A" basis "prospect", cite ou paraphrase les mots du prospect qui justifient la confidence (ex. "« on devrait avoir 20k, à confirmer avec la DAF », dit avec hésitation par la RRH").
- source : type + date de l'échange qui le prouve, ex. "Call 02/10/2026", "Email 18/09/2026", "Claap 05/10/2026", "CRM" pour une hypothèse issue du CRM, null si aucune
- basis : "prospect" ou "internal" pour un statut "A" (voir ci-dessus), null sinon
- confidence : pour un "A" basis "prospect" seulement, 20 à 80 par pas de 10 (voir la grille ci-dessus), null sinon
- action : UNE action concrète pour passer en "K" (20 mots max)

=== STABILITÉ ===
Si un "KUNA précédent" est fourni : repars de lui, mais revérifie chaque critère contre les échanges. Garde un "K" seulement si l'échange cité le confirme toujours ; rétrograde-le si un échange plus récent le contredit ou si sa date de décision est passée sans nouvelle confirmation. Ne change pas un statut sans fait nouveau : la colonne de la carte ne doit bouger que sur un fait. De même, garde la confidence précédente d'un "A" basis "prospect" tant qu'aucun échange nouveau ne porte sur ce critère ; change-la seulement si le prospect en a reparlé (plus sûr, plus précis, plus hésitant) ou si une autre personne l'a corroboré ou contredit.

=== RÉSUMÉ PAR LETTRE (bant_notes) ===
Une ligne par lettre BANT, 12 mots MAXIMUM (compte-les), style télégraphique, factuelle, sans note ni jugement de score, sans date ni source (elles sont dans le KUNA), dans la langue des échanges :
- budget : ce qu'on sait du budget (montant, ligne, qui l'a dit)
- authority : Economic Buyer, champion, processus de validation
- need : urgence (pourquoi maintenant), population cible, contexte
- timeline : date de décision ou de déploiement
Exemple : "20k€ POC proposé par Coachello, pas encore validé par le prospect".

${COMMITTEE_METHOD_PROMPT}
champion_is_gatekeeper : true si le champion filtre lui-même l'accès à l'EB (signal de danger).

=== GO-LIVE ===
go_live_date : date à laquelle le prospect veut que ses premiers collaborateurs aient accès à Coachello, UNIQUEMENT si le prospect l'a donnée (YYYY-MM-DD, 1er du mois si seul le mois est connu). Sinon null. N'invente jamais.

=== TOPO (summary) ===
summary : le topo du deal en UNE phrase, affiché en tête de fiche pour comprendre le deal en 5 secondes. 30 mots MAXIMUM (compte-les), 2 ou 3 points enchaînés par des virgules, dans cet ordre :
1. L'offre, en premiers mots : "AI" (coach IA et/ou role-play IA, sans coach humain), "Hybrid" (coaching humain + IA : coach IA entre les sessions et/ou role-plays), "Human" (coaching humain seul). Précise entre parenthèses ce qui la compose si c'est utile, et la population si elle est connue (ex. "Hybrid (human coaching + AI role-play) for 120 managers"). L'offre vient de ce que le prospect demande dans les échanges ; à défaut, de l'offre cochée dans HubSpot (AI Roleplay = AI, Human Coaching = Human, les deux = Hybrid) ; si rien ne permet de le dire, écris que l'offre n'est pas encore définie. N'invente jamais.
2. Où en est réellement le deal : la dernière étape concrète faite avec le prospect (R1, démo, proposition envoyée, POC...) et ce qu'on attend maintenant.
3. Facultatif : ce qui décidera du deal (blocage, concurrent, échéance donnée par le prospect).
Factuel, sans score ni jugement, sans date inventée (une date citée vient du contexte). Pas de "le prospect" : nomme l'entreprise ou la personne si besoin.
Exemple : "Hybrid (human coaching + AI role-play) for 120 managers, proposal sent on 20 Nov, waiting for the CFO's budget sign-off."
En français, l'offre s'écrit "IA", "Hybride" ou "Humain" : "Humain pour 15 directeurs, R1 tenu avec la DRH, elle revient avec le budget 2027 fin janvier."

Rédige evidence, action, bant_notes, summary et les noms dans la langue des échanges du deal (ne traduis pas).

=== INSTRUCTIONS ===
- REASONING : chaque point fait 5-8 mots MAX. Concentre-toi sur la DYNAMIQUE du deal (momentum, réactivité du prospect, progression), PAS sur la qualification (déjà dans le KUNA). Max 3 strengths, 3 weaknesses.
- Réponds UNIQUEMENT en JSON valide :
{
  "kuna": [
    { "key": "budget", "status": "K|U|N|A", "basis": "prospect|internal|null", "confidence": "20-80 ou null", "evidence": "...", "source": "Call 02/10/2026 ou null", "action": "..." }
  ],
  "bant_notes": { "budget": "...", "authority": "...", "need": "...", "timeline": "..." },
  "summary": "le topo en une phrase : offre AI / Hybrid / Human, où en est le deal, point décisif (30 mots max)",
  "reasoning": {
    "strengths": ["signal positif court (5-8 mots max)", "autre signal"],
    "weaknesses": ["signal négatif court (5-8 mots max)", "autre signal"],
    "crm_alert": "incohérence CRM ou d'étape en une phrase courte, ou null"
  },
  "next_move": {
    "action": "LA prochaine action pour faire avancer ce deal, 14 mots max, commence par un verbe",
    "by": "YYYY-MM-DD ou null",
    "steps": ["étape concrète 1 (18 mots max)", "étape 2", "étape 3 optionnelle"],
    "why": "pourquoi maintenant : le risque ou le levier, 20 mots max"
  },
  "qualification": {
    "budget": "valeur/fourchette connue ou null",
    "estimatedBudget": "estimation chiffrée si disponible ou null",
    "authority": "nom et rôle du décisionnaire identifié ou null",
    "need": "besoin principal qualifié en une phrase ou null",
    "champion": "nom du champion interne si mentionné ou null",
    "needDetailed": "description détaillée du besoin ou null",
    "timeline": "horizon temporel identifié (ex: Q3 2025) ou null",
    "strategicFit": "raison concrète du fit avec Coachello ou null"
  },
  "key_events": [
    { "date": "YYYY-MM-DD", "label": "Titre court (ex: Devis envoyé)", "type": "devis|contrat|echange_important|objection|relance|decision|reunion|autre", "description": "1 phrase de contexte" }
  ],
  "committee": {
    "members": [
      { "role": "economic_buyer", "name": "Prénom Nom ou null", "title": "fonction ou null", "status": "talked|known|unknown" }
    ],
    "champion_is_gatekeeper": false
  },
  "go_live_date": "YYYY-MM-DD ou null"
}

kuna : EXACTEMENT 10 entrées, une par clé, dans cet ordre : budget, decision_date, economic_buyer, champion, approval_process, competition, urgency, org_context, target_population, exec_sponsor.
committee.members : EXACTEMENT 5 entrées, une par rôle : economic_buyer, champion, influencer, end_user, gatekeeper.

next_move : la prochaine action, lisible d'un coup d'oeil (affichée en bandeau en tête de fiche).
- action : UNE phrase de 14 mots maximum (compte-les), avec qui et quoi. Une seule action : pas de point-virgule, pas de liste, pas de deuxième objectif. Le détail va dans steps.
- by : échéance UNIQUEMENT si elle découle d'un fait du contexte (date de décision, comité, deadline RFP, relance promise). Sinon null. N'invente jamais.
- steps : 2 à 3 étapes concrètes et ordonnées pour réaliser l'action (nommer les personnes, les documents, les questions à poser).
- why : le risque ou le levier qui justifie cette action maintenant. Si un concurrent est détecté, inclure la différenciation ou l'urgence.
Rédige next_move dans la langue des échanges AVEC LE PROSPECT (emails, meetings, Claap), pas dans celle des messages Slack internes. Ne traduis pas.

key_events : extrais les moments DATÉS qui retracent le parcours du deal (devis/proposition envoyé, échange ou réunion important, objection majeure, relance décisive, décision ou engagement du prospect…). Convertis les dates DD/MM/YYYY du contexte en YYYY-MM-DD. N'invente JAMAIS de date : si un événement ne peut pas être daté depuis le contexte, ne l'inclus pas. Renvoie un tableau vide s'il n'y a aucun événement datable.

${NO_EM_DASH_RULE}`;

  // Reliability = how much context was available (proxied by non-empty fields)
  const contextFields = [p.amount, p.closedate, contactLines, engagementLines, p.description].filter(Boolean).length;
  const reliability = Math.min(contextFields, 5) as DealScoringRequest["reliability"];

  return {
    params: {
      model: claudeModel,
      // KUNA (10 entrées, base comprise) + bant_notes + committee + key events +
      // next move : 3 à 5k tokens de sortie sur un deal riche ; une sortie
      // tronquée n'est jamais un score (le précédent est gardé).
      max_tokens: 8000,
      system: enableCache
        ? [{ type: "text", text: systemPrompt, cache_control: { type: "ephemeral" } }]
        : systemPrompt,
      messages: [{ role: "user", content: context }],
      ...noExtendedThinking(claudeModel),
    },
    reliability,
    slackError: slack.messages.length === 0 && slack.error && slack.error !== "no company name" ? slack.error : null,
  };
}

/** Topo du deal : une phrase propre (sans tiret long ni guillemets autour), null si vide. */
function sanitizeDealSummary(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = stripEmDashes(raw).replace(/\s+/g, " ").trim().replace(/^["«“]\s*|\s*["»”]$/g, "");
  if (!s || s.toLowerCase() === "null") return null;
  return s.length > 400 ? `${s.slice(0, 399).trimEnd()}…` : s;
}

/**
 * Lit la réponse du modèle (appel direct ou résultat de la Batch API) et calcule
 * le score BANT. Lève si la sortie est tronquée, illisible ou si le KUNA est
 * incomplet : l'appelant n'écrit rien et le score précédent est gardé.
 */
export function parseDealScoringMessage(
  message: Pick<Anthropic.Message, "content" | "stop_reason">,
  reliability: DealScoringRequest["reliability"],
): ScoreOneDealResult {
  if (message.stop_reason === "max_tokens") throw new Error("Score not computed: AI output truncated (previous score kept)");
  const raw = textOf(message.content);
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error("Score not computed: invalid AI output (previous score kept)");

  const ai = JSON.parse(jsonMatch[0]);

  // Le score vient du KUNA : sans les 8 critères notés, pas de chiffre (le
  // précédent est conservé et rien n'est écrit dans HubSpot).
  const scoredCount = countScoredKunaEntries(ai.kuna, BANT_SCORED_KEYS);
  if (scoredCount < BANT_SCORED_KEYS.length) {
    throw new Error(`Score not computed: KUNA incomplete (${scoredCount}/${BANT_SCORED_KEYS.length} scored criteria, previous score kept)`);
  }
  const committee = sanitizeCommittee(ai.committee);
  const kuna = reconcileKunaWithCommittee(sanitizeKuna(ai.kuna), committee) as KunaEntry[];
  const bant = computeBantScore(kuna);

  const notes = (ai.bant_notes && typeof ai.bant_notes === "object" ? ai.bant_notes : {}) as Partial<Record<BantKey, unknown>>;
  const components: ScoreComponent[] = bantComponents(bant).map((c) => {
    const note = typeof notes[c.key] === "string" ? (notes[c.key] as string).trim() : "";
    return note ? { ...c, note } : c;
  });

  const score: DealScore = { total: bant.total, components, reliability };
  // Format reasoning as structured bullet points
  let reasoning: string;
  if (typeof ai.reasoning === "object" && ai.reasoning !== null) {
    const lines: string[] = [];
    for (const s of ai.reasoning.strengths ?? []) lines.push(`✓ ${s}`);
    for (const w of ai.reasoning.weaknesses ?? []) lines.push(`✗ ${w}`);
    if (ai.reasoning.crm_alert && ai.reasoning.crm_alert !== "null") lines.push(`⚠ ${ai.reasoning.crm_alert}`);
    reasoning = lines.join("\n");
  } else {
    reasoning = ai.reasoning ?? "";
  }
  // Ancien format (texte) toléré : un modèle qui renverrait encore next_action.
  const next_move = sanitizeNextMove(ai.next_move);
  const next_action: string = next_move ? flattenNextMove(next_move) : typeof ai.next_action === "string" ? ai.next_action : "";
  const qualification: Record<string, string | null> = {
    budget:         ai.qualification?.budget         ?? null,
    estimatedBudget: ai.qualification?.estimatedBudget ?? null,
    authority:      ai.qualification?.authority      ?? null,
    need:           ai.qualification?.need           ?? null,
    champion:       ai.qualification?.champion       ?? null,
    needDetailed:   ai.qualification?.needDetailed   ?? null,
    timeline:       ai.qualification?.timeline       ?? null,
    strategicFit:   ai.qualification?.strategicFit  ?? null,
    // Topo en une phrase (en tête de fiche) : rangé ici pour éviter une migration.
    summary:        sanitizeDealSummary(ai.summary),
  };

  const key_events: DealKeyEvent[] = Array.isArray(ai.key_events)
    ? ai.key_events
        .map((e: { date?: string; label?: string; type?: string; description?: string }) => {
          const date = typeof e?.date === "string" ? e.date.trim() : "";
          const label = typeof e?.label === "string" ? e.label.trim() : "";
          if (!date || !label || Number.isNaN(new Date(date).getTime())) return null;
          const type = KEY_EVENT_TYPES.includes(e?.type as DealKeyEventType)
            ? (e!.type as DealKeyEventType)
            : "autre";
          return { date, label, type, description: e?.description?.trim() ?? "" };
        })
        .filter((e: DealKeyEvent | null): e is DealKeyEvent => e !== null)
    : [];

  return {
    ...score,
    bant,
    reasoning,
    next_action,
    next_move,
    qualification,
    key_events,
    kuna,
    committee,
    go_live_date: sanitizeGoLiveDate(ai.go_live_date),
  };
}

/** Origine d'un scoring : un call analysé, un Rescore manuel, ou "Score all" (et le cron qui l'appelle). */
export type DealScoreTrigger = "call" | "manual" | "batch";

/**
 * Persiste un résultat de scoring dans `deal_scores`. Partagé par le Rescore
 * d'un deal, "Score all deals" et l'analyse d'un call. Les colonnes optionnelles
 * (key_events, kuna, committee, go_live_date) sont écrites à part, en
 * best-effort : tant que leur migration n'est pas appliquée, le scoring continue.
 *
 * Décision d'Arthur du 30/11 : chaque rescoring remplace le score, carte
 * synchronisée ou non, et l'écrit dans HubSpot. Cette fonction ne touche pas
 * HubSpot : le Rescore, "Score all" et le lot passent par
 * persistAndSyncDealScore (lib/deals/score-sync.ts), le call par
 * lib/sales-coach/card-flow.ts. `trigger` est gardé pour les appelants.
 */
export async function persistDealScore(
  dealId: string,
  result: ScoreOneDealResult,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _opts: { trigger?: DealScoreTrigger } = {},
): Promise<void> {
  const { error } = await db.from("deal_scores").upsert({
    deal_id: dealId,
    score: { total: result.total, components: result.components, reliability: result.reliability },
    reasoning: result.reasoning,
    next_action: result.next_action,
    qualification: result.qualification ?? null,
    scored_at: new Date().toISOString(),
  }, { onConflict: "deal_id" });
  if (error) throw new Error(`deal_scores upsert: ${error.message}`);

  // Marqueur du modèle (colonne de la migration du 30/11, best-effort) : le
  // delta du récap de call ne compare que deux scores BANT.
  const { error: smErr } = await db.from("deal_scores").update({ score_model: SCORE_MODEL }).eq("deal_id", dealId);
  if (smErr) console.warn("[deal-scoring] score_model non écrit:", smErr.message);

  if (result.key_events?.length) {
    const { error: keErr } = await db
      .from("deal_scores")
      .update({ key_events: result.key_events })
      .eq("deal_id", dealId);
    if (keErr) console.warn("[deal-scoring] key_events non persistés (migration ?):", keErr.message);
  }

  // KUNA illisible (JSON tronqué) : on garde la version précédente plutôt que
  // d'effacer une qualification valide.
  if (result.kuna?.length) {
    const { error: kErr } = await db
      .from("deal_scores")
      .update({ kuna: result.kuna, committee: result.committee, go_live_date: result.go_live_date })
      .eq("deal_id", dealId);
    if (kErr) console.warn("[deal-scoring] KUNA non persisté (migration deal_scores_kuna.sql ?):", kErr.message);
  }

  // Toujours écrit (même null) : un next_move périmé ne doit pas masquer le
  // next_action texte du scoring courant.
  const { error: nmErr } = await db
    .from("deal_scores")
    .update({ next_move: result.next_move })
    .eq("deal_id", dealId);
  if (nmErr) console.warn("[deal-scoring] next_move non persisté (migration deals_next_move_reopen_chat.sql ?):", nmErr.message);
}

// Faits donnés par le prospect pendant un call, lus par l'IA puis vérifiés en
// code (lib/sales-coach/call-facts-check.ts). Calculés pendant l'analyse du
// meeting, rangés dans sales_coach_analyses.call_facts ; l'écriture HubSpot a
// lieu plus tard, une fois la carte sûre (lib/sales-coach/call-publish.ts).

import type Anthropic from "@anthropic-ai/sdk";
import { db } from "@/lib/db";
import { anthropicClient } from "@/lib/anthropic-client";
import { CALL_FIELD_LABELS, CALL_FIELD_OPTIONS } from "@/lib/hubspot/call-fields";
import { logUsage } from "@/lib/log-usage";
import { withForcedTool } from "@/lib/models/compat";
import { getModelPreference } from "@/lib/models/get-model-preference";
import { NO_EM_DASH_RULE } from "@/lib/no-em-dash";
import { checkFacts, checkNextStep, cleanText, parseTurns, type CallFact, type CallNextStep, type RejectedFact, type SpeakerContext } from "./call-facts-check";
import { outputLangDirective, type OutputLang } from "./language";

export const CALL_FACTS_MODEL_KEY = "call_facts";
export const DEFAULT_CALL_FACTS_MODEL = "claude-sonnet-5-5";

export interface CallFacts {
  model: string | null;
  extracted_at: string;
  lang: OutputLang;
  facts: CallFact[];
  rejected: RejectedFact[];
  next_step: CallNextStep | null;
  /** Ce que ce call a changé, 3 points au plus. */
  changes: string[];
  /** Extraction en échec : la note part sans champ. */
  error?: string | null;
}

const optionLines = (field: keyof typeof CALL_FIELD_OPTIONS) =>
  Object.entries(CALL_FIELD_OPTIONS[field] ?? {})
    .map(([k, o]) => `    - ${k} : ${o.when}`)
    .join("\n");

const SYSTEM_PROMPT = `Tu lis la transcription d'un call de Coachello (coaching humain et AI Role-Play pour les entreprises) et tu relèves UNIQUEMENT ce que l'interlocuteur externe (prospect ou client) a dit clairement. Ce que tu relèves remplit des champs du CRM : une erreur y reste. Dans le doute, ne relève rien.

Réponds uniquement avec l'outil call_facts.

=== RÈGLES ===
- Chaque fait vient avec "quotes" : la phrase copiée MOT POUR MOT de la transcription, dans sa langue d'origine, prise dans UNE seule réplique d'UNE personne externe, 12 à 250 caractères, sans couper ni reformuler ni corriger. Le code la recherche : une phrase introuvable, ou dite par un Coachello, fait rejeter le fait. Pour needs, target_population, tools_they_use et geographic_scope : jusqu'à 3 phrases, qui ensemble prouvent la valeur. Pour les autres champs : une seule phrase.
- Quelqu'un qui ne lit QUE ces phrases, en sachant quel champ est rempli, doit arriver à la même valeur. Un "oui" à une proposition de Coachello ne suffit pas. Une seconde lecture, sans la transcription, rejette les phrases hors sujet : choisis les plus explicites, ou laisse le champ.
- La valeur ne contient que ce que disent les phrases : pas de nom, de nombre ou de détail venu d'ailleurs dans le call.
- Ne déduis rien : ni du poste, ni du ton, ni de la taille de l'entreprise, ni d'une offre faite par Coachello.
- Un champ au plus une fois. Si le prospect change d'avis pendant le call, garde la dernière version.
- Seulement ce qui concerne CE projet avec Coachello (pas un ancien prestataire, pas un exemple).

=== CHAMPS (facts) ===
- budget_confirmed : état du budget. value = une clé :
${optionLines("budget_confirmed")}
- estimated_budget : budget TOTAL annoncé par le prospect pour le projet. value = le nombre seul (ex. "20000"). Un seul montant dans la phrase, jamais une fourchette, jamais un prix par personne ou par séance, jamais un prix donné par Coachello.
- authority : qui décide. value = une clé :
${optionLines("authority")}
- champion : qui porte le projet en interne. value = une clé, seulement si la phrase le dit explicitement :
${optionLines("champion")}
- need : nature du besoin. value = une clé :
${optionLines("need")}
- timeline : date de décision ou de démarrage visée, donnée par le prospect. value = YYYY-MM-DD (1er du mois si seul le mois est dit). Jamais la date d'un rendez-vous, d'une démo, d'un test ou d'une relance.
- needs : le besoin en une phrase de 25 mots au plus.
- target_population : qui serait accompagné, en 15 mots au plus.
- estimated_number_of_coachees : nombre de personnes à accompagner. value = le nombre seul. Un seul nombre dans la phrase.
- required_languages : langue exigée pour le programme. value = une clé (une entrée par langue) :
${optionLines("required_languages")}
- tools_they_use : outils cités par le prospect (LMS, SIRH, Teams, Slack...), séparés par des virgules.
- geographic_scope : pays ou régions où le programme serait déployé, cités par le prospect. Pas les villes des testeurs ni d'une personne.

=== PROCHAINE ÉTAPE (next_step) ===
L'action principale convenue pour la suite, dite par n'importe qui dans le call et acceptée. action : une phrase de 15 mots au plus, commence par un verbe, dit qui fait quoi, sans date ni "cette semaine" ou "lundi prochain" (la date va dans date). date : YYYY-MM-DD, seulement si la phrase donne un jour précis ("le 16", "vendredi", "demain", "end of this week" = vendredi) ; null si c'est vague ("before Christmas", "in two weeks"). quote : la phrase exacte. Rien de convenu = null.

=== CE QUE LE CALL A CHANGÉ (changes) ===
3 points au plus, 15 mots au plus chacun : ce que ce call apprend ou fait avancer par rapport au contexte fourni. Uniquement des faits dits dans le call, les plus importants pour faire avancer le compte. Pas de jugement sur le commercial. Liste vide si rien de nouveau.

${NO_EM_DASH_RULE}`;

const factsSchema = {
  type: "array",
  description: "Faits dits clairement par l'interlocuteur externe. Vide si aucun.",
  items: {
    type: "object",
    properties: {
      field: {
        type: "string",
        enum: ["budget_confirmed", "estimated_budget", "authority", "champion", "need", "timeline", "needs", "target_population", "estimated_number_of_coachees", "required_languages", "tools_they_use", "geographic_scope"],
      },
      value: { type: "string" },
      quotes: { type: "array", items: { type: "string" }, description: "Phrase(s) de l'externe, copiées mot pour mot." },
    },
    required: ["field", "value", "quotes"],
  },
} as const;

const baseProperties = {
  next_step: {
    type: ["object", "null"],
    properties: {
      action: { type: "string" },
      date: { type: ["string", "null"], description: "YYYY-MM-DD, seulement si dite" },
      quote: { type: "string" },
    },
    required: ["action", "date", "quote"],
  },
  changes: { type: "array", items: { type: "string" }, description: "3 points au plus" },
} as const;

function tool(withFields: boolean): Anthropic.Tool {
  return {
    name: "call_facts",
    description: "Ce que le call apprend sur le deal, avec la phrase exacte qui le prouve.",
    input_schema: {
      type: "object" as const,
      properties: withFields ? { facts: factsSchema, ...baseProperties } : { ...baseProperties },
      required: withFields ? ["facts", "next_step", "changes"] : ["next_step", "changes"],
    } as unknown as Anthropic.Tool["input_schema"],
  };
}

/** Noms des Coachello, pour reconnaître qui parle. Lève si la table est illisible (sinon tout passerait pour externe). */
export async function loadSpeakerContext(input: {
  recorderEmail: string | null;
  internalEmails: string[] | null;
  participants: { name?: string | null; email?: string | null }[] | null;
}): Promise<SpeakerContext> {
  const { data, error } = await db.from("users").select("name");
  if (error) throw new Error(`users unreadable: ${error.message}`);
  const internalNames = ((data ?? []) as { name: string | null }[]).map((u) => u.name ?? "").filter((n) => n.trim().length > 2);
  if (!internalNames.length) throw new Error("no CoachelloHQ user name: speakers cannot be told apart");
  const internalEmails = [...new Set([...(input.internalEmails ?? []), input.recorderEmail ?? ""].map((e) => e.toLowerCase().trim()).filter((e) => e.includes("@")))];
  const externals = (input.participants ?? []).filter((p) => !/@coachello\./i.test(p?.email ?? ""));
  return { internalNames, internalEmails, externals };
}

const PROOF_TOOL: Anthropic.Tool = {
  name: "proof_check",
  description: "Pour chaque ligne, la phrase suffit-elle à prouver la valeur ?",
  input_schema: {
    type: "object" as const,
    properties: {
      results: {
        type: "array",
        items: {
          type: "object",
          properties: { n: { type: "number", description: "Numéro de la ligne" }, proves: { type: "boolean" } },
          required: ["n", "proves"],
        },
      },
    },
    required: ["results"],
  },
};

/** Ce que le champ veut dire, pour la seconde lecture : un test ou un rendez-vous n'est pas le programme. */
const FIELD_MEANING: Partial<Record<CallFact["field"], string>> = {
  geographic_scope: "pays ou sites où le programme serait déployé, pas ceux d'un test ou d'une personne",
  target_population: "personnes qui seraient accompagnées par le programme, pas les testeurs",
  estimated_number_of_coachees: "nombre de personnes du programme, pas les testeurs",
  tools_they_use: "outils de l'entreprise du prospect (LMS, SIRH, messagerie...)",
};

const PROOF_SYSTEM = `Tu relis des champs CRM avant écriture. Pour chaque ligne : le champ, la valeur proposée, et la ou les phrases du prospect ("[...]" sépare deux phrases). Les phrases sont exactes et viennent bien du prospect, pendant un call où Coachello vend du coaching à son entreprise : ne remets pas cela en doute.

proves = true si un commercial raisonnable, avec ces seules phrases, remplirait ce champ avec cette valeur. Le langage oral, les hésitations, une traduction, un résumé fidèle et des pronoms évidents ("on", "we", "ils") sont normaux et acceptés. Une intention clairement dite suffit (ex. "on veut finaliser avant le 20" donne un horizon de décision).

proves = false si les phrases parlent d'autre chose que ce champ, disent le contraire, ou si un élément important de la valeur (un nom, un nombre, une population, un décideur) n'y est pas du tout.

Réponds avec l'outil proof_check, une entrée par ligne.`;

/** Seconde lecture, sans la transcription : la phrase suffit-elle à prouver la valeur ? Lève si illisible (rien n'est alors gardé). */
async function proveFacts(facts: CallFact[], model: string, userId: string | null): Promise<{ kept: CallFact[]; dropped: CallFact[] }> {
  if (!facts.length) return { kept: [], dropped: [] };
  const lines = facts.map((f, i) => {
    const opt = Object.values(CALL_FIELD_OPTIONS[f.field] ?? {}).find((o) => o.value === f.value);
    const value = opt ? opt.when : f.field === "timeline" ? "le prospect donne une date visée pour choisir son prestataire ou démarrer le programme (pas la date d'un rendez-vous, d'un test ou d'une relance)" : f.value;
    return `${i + 1}. Champ : ${CALL_FIELD_LABELS[f.field]}${FIELD_MEANING[f.field] ? ` (${FIELD_MEANING[f.field]})` : ""}\n   Valeur : ${value}\n   Phrase : "${f.quote}"`;
  });
  const msg = await anthropicClient({ timeout: 120_000 }).messages
    .stream(withForcedTool({ model, max_tokens: 1000, system: PROOF_SYSTEM, messages: [{ role: "user", content: lines.join("\n\n") }], tools: [PROOF_TOOL] }, PROOF_TOOL.name))
    .finalMessage();
  logUsage(userId, model, msg.usage.input_tokens, msg.usage.output_tokens, "sales_coach_call_facts");
  const block = msg.content.find((b) => b.type === "tool_use");
  if (!block || !("input" in block)) throw new Error("proof check: no tool_use block");
  const results = (block.input as { results?: { n?: unknown; proves?: unknown }[] }).results;
  if (!Array.isArray(results)) throw new Error("proof check: unreadable output");
  const proved = new Set(results.filter((r) => r?.proves === true).map((r) => Number(r.n)));
  return { kept: facts.filter((_, i) => proved.has(i + 1)), dropped: facts.filter((_, i) => !proved.has(i + 1)) };
}

/** Lit un call. Ne lève jamais : une erreur est rangée dans `error`, la note partira sans champ. */
export async function extractCallFacts(input: {
  transcript: string;
  withFields: boolean;
  meetingTitle: string | null;
  meetingStartedAt: string | null;
  /** Contexte connu avant ce call (meetings précédents), pour dire ce qui a changé. */
  previousContext: string;
  speakers: Parameters<typeof loadSpeakerContext>[0];
  userId: string | null;
  lang: OutputLang;
}): Promise<CallFacts> {
  const base: CallFacts = { model: null, extracted_at: new Date().toISOString(), lang: input.lang, facts: [], rejected: [], next_step: null, changes: [] };
  try {
    const meetingAt = input.meetingStartedAt ?? new Date().toISOString();
    const turns = parseTurns(input.transcript);
    if (!turns.length) throw new Error("transcript has no speaker lines");
    const ctx = await loadSpeakerContext(input.speakers);
    const model = await getModelPreference(CALL_FACTS_MODEL_KEY, DEFAULT_CALL_FACTS_MODEL);
    const t = tool(input.withFields);
    const prompt = [
      `## Call`,
      `- Titre : ${input.meetingTitle ?? "?"}`,
      `- Date : ${meetingAt.slice(0, 10)}`,
      `- Coachello : ${[...ctx.internalEmails].join(", ") || "?"}`,
      `- Externes : ${ctx.externals.map((e) => [e.name, e.email].filter(Boolean).join(" ")).filter(Boolean).join(", ") || "?"}`,
      ``,
      `## Contexte connu avant ce call`,
      input.previousContext,
      ``,
      `## Transcription`,
      input.transcript,
      ``,
      outputLangDirective(input.lang),
      `(Les "quote" restent dans la langue parlée, sans traduction.)`,
    ].join("\n");
    const msg = await anthropicClient({ timeout: 300_000 }).messages
      .stream(withForcedTool({ model, max_tokens: 4000, system: SYSTEM_PROMPT, messages: [{ role: "user", content: prompt }], tools: [t] }, t.name))
      .finalMessage();
    logUsage(input.userId, model, msg.usage.input_tokens, msg.usage.output_tokens, "sales_coach_call_facts");
    if (msg.stop_reason === "max_tokens") throw new Error("AI output truncated");
    const block = msg.content.find((b) => b.type === "tool_use");
    if (!block || !("input" in block)) throw new Error("no tool_use block");
    const out = (block.input ?? {}) as Record<string, unknown>;
    const checked = input.withFields ? checkFacts(out.facts, turns, ctx, meetingAt) : { facts: [], rejected: [] };
    const { kept, dropped } = await proveFacts(checked.facts, model, input.userId);
    return {
      ...base,
      model,
      facts: kept,
      rejected: [...checked.rejected, ...dropped.map((f) => ({ field: f.field, value: f.value, quote: f.quote, reason: "quote_does_not_prove" }))],
      next_step: checkNextStep(out.next_step, turns, ctx, meetingAt),
      changes: (Array.isArray(out.changes) ? out.changes : []).map((c) => cleanText(c, 160)).filter((c) => c.length > 3).slice(0, 3),
    };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.warn("[call-facts] extraction failed:", message);
    return { ...base, error: message.slice(0, 300) };
  }
}

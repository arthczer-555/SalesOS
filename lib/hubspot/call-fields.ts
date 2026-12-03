// Champs du deal HubSpot que CoachelloHQ peut remplir après un call, et la règle
// qui décide de l'écriture (décisions d'Arthur du 03/12/2026) :
//  - une saisie humaine n'est jamais remplacée ; CoachelloHQ ne met à jour que
//    ses propres valeurs (reconnues par le journal hubspot_write_log) ;
//  - un champ vidé par quelqu'un n'est pas re-rempli ;
//  - seule exception : Next step, remplacé si son texte date d'avant le call ;
//  - "-", "/", "n/a"... comptent comme vides.
// Amount, Close Date, étape, owner, perte, contrat : jamais ici. Module PUR.

export const CALL_FIELD_LABELS = {
  budget_confirmed: "Budget",
  estimated_budget: "Estimated budget",
  authority: "Authority",
  champion: "Champion",
  need: "Need",
  timeline: "Timeline",
  needs: "Need detailed",
  target_population: "Target population",
  estimated_number_of_coachees: "Number of coachees",
  required_languages: "Required languages",
  tools_they_use: "Tools they use",
  geographic_scope: "Geographic scope",
  hs_next_step: "Next step",
} as const;

export type CallField = keyof typeof CALL_FIELD_LABELS;
export const CALL_FIELDS = Object.keys(CALL_FIELD_LABELS) as CallField[];
export const isCallField = (v: string): v is CallField => Object.prototype.hasOwnProperty.call(CALL_FIELD_LABELS, v);

const NUMBER_FIELDS: ReadonlySet<CallField> = new Set(["estimated_budget", "estimated_number_of_coachees"]);

/** Valeurs HubSpot autorisées (value -> libellé affiché). Sous-ensemble volontaire des listes HubSpot. */
export const CALL_FIELD_OPTIONS: Partial<Record<CallField, Record<string, { value: string; label: string; when: string }>>> = {
  budget_confirmed: {
    approved: { value: "Approved budget / existing budget line", label: "Approved budget / existing budget line", when: "le budget est validé, ou une ligne existe déjà" },
    identified: { value: "Budget identified but not approved", label: "Budget identified but not approved", when: "une enveloppe est annoncée, pas encore validée" },
    depends: { value: "The budget depends on a business case or pilot project", label: "Depends on a business case or pilot", when: "le budget dépend d'un business case ou d'un pilote" },
    exploration: { value: "Exploration without a budget", label: "Exploration without a budget", when: "il explore, sans budget pour l'instant" },
    none: { value: "No budget planned", label: "No budget planned", when: "il dit qu'aucun budget n'est prévu" },
  },
  authority: {
    decider_accessible: { value: "Décideur identifié et accessible", label: "Décideur identifié et accessible", when: "le décideur est nommé (nom ou fonction) ET il est dans le call, ou un échange avec lui est acquis" },
    decider_not_accessible: { value: "Décideur identifié mais non accessible", label: "Décideur identifié mais non accessible", when: "le décideur est nommé, mais nous n'avons pas d'accès à lui" },
    influencer: { value: "Influenceur ou prescripteur uniquement", label: "Influenceur ou prescripteur uniquement", when: "l'interlocuteur dit qu'il ne décide pas et ne nomme pas de décideur" },
    committee: { value: "Comité de décision / plusieurs acteurs", label: "Comité de décision / plusieurs acteurs", when: "la décision est prise à plusieurs (comité, plusieurs directions)" },
  },
  champion: {
    sponsor_and_champion: { value: "Identified decision-maker sponsor + active internal champion", label: "Decision-maker sponsor + active champion", when: "un décideur soutient le projet ET une personne le porte activement en interne" },
    sponsor_low: { value: "Sponsor identified but low level of commitment", label: "Sponsor identified, low commitment", when: "un sponsor est nommé mais peu engagé" },
    champion_only: { value: "Champion identified but no sponsor confirmed", label: "Champion identified, no sponsor confirmed", when: "une personne porte le projet en interne, sans sponsor décideur confirmé" },
    hr_sponsor: { value: "HR sponsor identified", label: "HR sponsor identified", when: "un responsable RH dit qu'il sponsorise le projet" },
  },
  need: {
    quantified: { value: "Critical Business Need", label: "Quantified business pain", when: "un problème business chiffré (turnover, performance, fusion...)" },
    strategic: { value: "Clear but unquantified strategic pain", label: "Clear but unquantified strategic pain", when: "un problème stratégique clair, sans chiffre" },
    transformation: { value: "Program related to strategic transformation (M&A, restructuring, executive alignment)", label: "Strategic transformation program", when: "un programme lié à une transformation (fusion, réorganisation, alignement du comité de direction)" },
    leadership_program: { value: "Structured Leadership Program", label: "Structured leadership program", when: "un programme de leadership structuré" },
    individual: { value: "Individual request / one-time request", label: "Individual or one-time request", when: "une demande individuelle ou ponctuelle" },
    operational: { value: "Immediate operational use cases (feedback, performance reviews, M&A, restructuring)", label: "Immediate operational use cases", when: "des cas d'usage opérationnels immédiats (feedback, entretiens annuels...)" },
    post_training: { value: "Need a scale post-training", label: "Scale after training", when: "passer à l'échelle après une formation" },
    ai_interest: { value: "Interest in AI research", label: "Interest in AI research", when: "un intérêt pour l'IA, sans besoin précis" },
    innovation: { value: "Interest in innovation / exploration", label: "Interest in innovation / exploration", when: "une exploration, de l'innovation" },
    curiosity: { value: "Nice to Have / Simple curiosity", label: "Nice to have / simple curiosity", when: "une simple curiosité" },
  },
  required_languages: {
    french: { value: "Français", label: "Français", when: "français" },
    english: { value: "Anglais", label: "Anglais", when: "anglais" },
    german: { value: "Allemand", label: "Allemand", when: "allemand" },
    italian: { value: "Italien", label: "Italien", when: "italien" },
    spanish: { value: "Espagnol", label: "Espagnol", when: "espagnol" },
    greek: { value: "Grec", label: "Grec", when: "grec" },
  },
};

/** Tranche de la liste Timeline, calculée depuis la date de décision donnée par le prospect. */
export function timelineBucket(decisionDate: string, meetingAt: string): string | null {
  const days = (Date.parse(`${decisionDate}T12:00:00Z`) - Date.parse(meetingAt)) / 864e5;
  if (!Number.isFinite(days) || days < -1) return null;
  if (days <= 31) return "Moins de 1 mois";
  if (days <= 92) return "1-3 mois";
  if (days <= 184) return "3-6 mois";
  return "+6 mois";
}

export const TIMELINE_LABELS: Record<string, string> = {
  "Moins de 1 mois": "Less than 1 month",
  "1-3 mois": "1-3 months",
  "3-6 mois": "3-6 months",
  "+6 mois": "More than 6 months",
};

/** Libellé lisible d'une valeur (listes HubSpot), sinon la valeur telle quelle. */
export function callFieldDisplay(field: CallField, value: string): string {
  if (field === "timeline") return TIMELINE_LABELS[value] ?? value;
  const opt = Object.values(CALL_FIELD_OPTIONS[field] ?? {}).find((o) => o.value === value);
  if (opt) return opt.label;
  if (NUMBER_FIELDS.has(field) && Number.isFinite(Number(value))) return Number(value).toLocaleString("en-US");
  return value;
}

const PLACEHOLDER = /^(?:[-_/.?*x\s]+|n\/?a|none|tbd|tbc|na|nc|aucun|à définir|a definir)$/i;

/** Vide, ou rempli d'un caractère de remplissage ("-", "/", "n/a"). */
export function isBlankField(value: string | null | undefined): boolean {
  const v = (value ?? "").trim();
  return v === "" || PLACEHOLDER.test(v);
}

export function sameFieldValue(field: CallField, a: string | null | undefined, b: string | null | undefined): boolean {
  const x = (a ?? "").trim();
  const y = (b ?? "").trim();
  if (NUMBER_FIELDS.has(field)) return x !== "" && y !== "" && Number(x) === Number(y);
  return x.replace(/\s+/g, " ").toLowerCase() === y.replace(/\s+/g, " ").toLowerCase();
}

/** Une écriture passée de CoachelloHQ sur un champ (journal, la plus récente d'abord). */
export interface OwnFieldWrite {
  kind: "write" | "revert";
  value: string | null;
  /** Début du call qui a donné la valeur. */
  meetingAt: string | null;
  analysisId: string | null;
}

export type FieldDecision =
  | { action: "write"; reason: "empty" | "own_value" | "stale_next_step" }
  | { action: "skip"; reason: "unchanged" | "human_value" | "cleared_by_someone" | "newer_call" };

export function decideField(input: {
  field: CallField;
  current: string | null;
  proposed: string;
  /** Dernière modification de la valeur actuelle dans HubSpot (ISO). */
  currentSetAt: string | null;
  ownWrites: OwnFieldWrite[];
  meetingAt: string;
}): FieldDecision {
  const { field, current, proposed, ownWrites } = input;
  const meetingMs = Date.parse(input.meetingAt);
  const last = ownWrites[0] ?? null;

  if (sameFieldValue(field, current, proposed)) return { action: "skip", reason: "unchanged" };

  const lastMs = last?.kind === "write" && last.meetingAt ? Date.parse(last.meetingAt) : Number.NaN;
  const newerCallWrote = Number.isFinite(lastMs) && lastMs > meetingMs;

  if (isBlankField(current)) {
    // Écrit par nous, puis vide : quelqu'un l'a effacé. Remis à vide par nous (call
    // déplacé vers une autre carte) : le champ est libre.
    if (last?.kind === "write") return { action: "skip", reason: "cleared_by_someone" };
    return { action: "write", reason: "empty" };
  }
  const ours = ownWrites.some((w) => w.kind === "write" && sameFieldValue(field, w.value, current));
  if (ours) return newerCallWrote ? { action: "skip", reason: "newer_call" } : { action: "write", reason: "own_value" };
  if (field === "hs_next_step") {
    const setMs = input.currentSetAt ? Date.parse(input.currentSetAt) : Number.NaN;
    if (Number.isFinite(setMs) && Number.isFinite(meetingMs) && setMs < meetingMs) return { action: "write", reason: "stale_next_step" };
  }
  return { action: "skip", reason: "human_value" };
}

// Score de qualification BANT (décision du 30/11/2026, remplace le score v1 à
// 7 dimensions notées par l'IA).
//
// Principe : l'IA ne note plus. Elle classe la preuve de chaque critère KUNA
// (confirmé par le prospect, dit mais pas validé, supposé par nous, inconnu),
// gradue l'assurance d'un "dit mais pas validé" (20 à 80 %, décision du 30/11)
// et ce module additionne. 4 lettres sur 25, total sur 100, avec les seuils du
// workflow HubSpot [PIPE] 01 de Gaëlle : moins de 40 Opportunity low, 40-59
// medium, 60-79 high, 80 et plus Qualified opportunity (pipeline Sales).
//
// Module PUR (ni réseau ni env) : importable côté client (fiche deal) comme
// côté serveur (scoring, récap de call, outils CoachelloAI).

import { KUNA_CONFIDENCE, KUNA_DIMENSIONS, type KunaEntry, type KunaKey } from "./kuna";

// ─── Bandes (seuils du workflow [PIPE] 01, définis une seule fois) ─────────

export type ScoreBand = "low" | "medium" | "high" | "qualified";

export const SCORE_THRESHOLDS = { medium: 40, high: 60, qualified: 80 } as const;

export function scoreBand(score: number): ScoreBand {
  if (score >= SCORE_THRESHOLDS.qualified) return "qualified";
  if (score >= SCORE_THRESHOLDS.high) return "high";
  if (score >= SCORE_THRESHOLDS.medium) return "medium";
  return "low";
}

/** Libellés courts (messages Slack de la bascule : "Score: 35 → 62 (High)"). */
export const SCORE_BAND_LABELS: Record<ScoreBand, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  qualified: "Qualified",
};

/** Libellés complets, ceux des colonnes HubSpot (fiche, board, récap de call). */
export const SCORE_BAND_DISPLAY: Record<ScoreBand, string> = {
  low: "Opportunity low",
  medium: "Opportunity medium",
  high: "Opportunity high",
  qualified: "Qualified opportunity",
};

const NEXT_BAND: Record<ScoreBand, { band: ScoreBand; threshold: number } | null> = {
  low: { band: "medium", threshold: SCORE_THRESHOLDS.medium },
  medium: { band: "high", threshold: SCORE_THRESHOLDS.high },
  high: { band: "qualified", threshold: SCORE_THRESHOLDS.qualified },
  qualified: null,
};

// ─── Barème ─────────────────────────────────────────────────────────────────

export type BantKey = "budget" | "authority" | "need" | "timeline";

export const BANT_MAX = 25;

/** Pas de 80 si une lettre est sous ce seuil : on n'entre pas au forecast avec un angle mort. */
export const BANT_LOCK_MIN = 13;

export const BANT_PILLARS: ReadonlyArray<{
  key: BantKey;
  letter: string;
  label: string;
  criteria: ReadonlyArray<{ key: KunaKey; weight: number }>;
}> = [
  { key: "budget", letter: "B", label: "Budget", criteria: [{ key: "budget", weight: 25 }] },
  {
    key: "authority",
    letter: "A",
    label: "Authority",
    criteria: [
      { key: "economic_buyer", weight: 10 },
      { key: "champion", weight: 8 },
      { key: "approval_process", weight: 7 },
    ],
  },
  {
    key: "need",
    letter: "N",
    label: "Need",
    criteria: [
      { key: "urgency", weight: 10 },
      { key: "target_population", weight: 10 },
      { key: "org_context", weight: 5 },
    ],
  },
  { key: "timeline", letter: "T", label: "Timeline", criteria: [{ key: "decision_date", weight: 25 }] },
];

/** Critères KUNA lus par le score (les 8 du barème). */
export const BANT_SCORED_KEYS: KunaKey[] = BANT_PILLARS.flatMap((p) => p.criteria.map((c) => c.key));

/** Critères KUNA affichés comme drapeaux, hors score. */
export const BANT_UNSCORED_KEYS: KunaKey[] = KUNA_DIMENSIONS.map((d) => d.key).filter(
  (k) => !BANT_SCORED_KEYS.includes(k),
);

// ─── Preuve d'un critère ────────────────────────────────────────────────────

/**
 * confirmed = K (confirmé par le prospect, source datée) ; stated = A dit par le
 * prospect mais pas validé ; assumed = A déduit par nous (CRM, interprétation) ;
 * unknown = U ou N.
 */
export type CriterionEvidence = "confirmed" | "stated" | "assumed" | "unknown";

export const CRITERION_EVIDENCE_LABELS: Record<CriterionEvidence, string> = {
  confirmed: "Confirmed",
  stated: "Stated",
  assumed: "Assumed",
  unknown: "Unknown",
};

export function criterionEvidence(entry: Pick<KunaEntry, "status" | "basis"> | null | undefined): CriterionEvidence {
  if (!entry) return "unknown";
  if (entry.status === "K") return "confirmed";
  if (entry.status === "A") return entry.basis === "prospect" ? "stated" : "assumed";
  return "unknown";
}

/**
 * Crédit d'un critère en pourcentage de son poids : confirmé 100, dit par le
 * prospect = son assurance (20 à 80 selon le ton, la précision et qui parle,
 * 50 pour un KUNA d'avant), supposé par nous ou inconnu 0.
 */
export function criterionCredit(entry: Pick<KunaEntry, "status" | "basis" | "confidence"> | null | undefined): number {
  const evidence = criterionEvidence(entry);
  if (evidence === "confirmed") return 100;
  if (evidence === "stated") return entry?.confidence ?? KUNA_CONFIDENCE.fallback;
  return 0;
}

/** "Stated 70%" pour un dit par le prospect, sinon le libellé seul. */
export function criterionEvidenceText(c: { evidence: CriterionEvidence; credit: number }): string {
  return c.evidence === "stated" ? `${CRITERION_EVIDENCE_LABELS.stated} ${c.credit}%` : CRITERION_EVIDENCE_LABELS[c.evidence];
}

/** Ce qu'il faut obtenir pour qu'un critère devienne confirmé (ligne "To reach ..."). */
export const CRITERION_GOALS: Record<"fr" | "en", Partial<Record<KunaKey, string>>> = {
  fr: {
    budget: "budget validé",
    decision_date: "date de décision confirmée",
    economic_buyer: "Economic Buyer rencontré",
    champion: "champion testé",
    approval_process: "processus de validation connu",
    urgency: "urgence confirmée",
    target_population: "population cible définie",
    org_context: "contexte organisationnel connu",
  },
  en: {
    budget: "budget validated",
    decision_date: "decision date confirmed",
    economic_buyer: "Economic Buyer met",
    champion: "champion tested",
    approval_process: "approval process mapped",
    urgency: "urgency confirmed",
    target_population: "target population defined",
    org_context: "org context known",
  },
};

// ─── Calcul ─────────────────────────────────────────────────────────────────

export type BantLevel = "strong" | "partial" | "weak";

/** >= 75 % de la lettre = strong, >= 25 % = partial, sinon weak. */
export function bantLevel(earned: number, max = BANT_MAX): BantLevel {
  if (earned >= max * 0.75) return "strong";
  if (earned >= max * 0.25) return "partial";
  return "weak";
}

export interface BantCriterion {
  key: KunaKey;
  label: string;
  weight: number;
  evidence: CriterionEvidence;
  /** Crédit en % du poids (criterionCredit). */
  credit: number;
  /** Points exacts du critère (peut être décimal : 70 % de 8 = 5,6). */
  points: number;
  entry: KunaEntry | null;
}

export interface BantPillar {
  key: BantKey;
  letter: string;
  label: string;
  /** Arrondi à l'entier : le total est la somme des 4 lettres affichées. */
  earned: number;
  max: number;
  level: BantLevel;
  criteria: BantCriterion[];
}

export interface BantScore {
  total: number;
  band: ScoreBand;
  /** Total plafonné à 79 par le verrou (une lettre sous BANT_LOCK_MIN). */
  capped: boolean;
  pillars: BantPillar[];
}

const labelOf = (key: KunaKey) => KUNA_DIMENSIONS.find((d) => d.key === key)?.label ?? key;

export function computeBantScore(kuna: KunaEntry[]): BantScore {
  const byKey = new Map(kuna.map((e) => [e.key, e]));
  const pillars: BantPillar[] = BANT_PILLARS.map((p) => {
    const criteria: BantCriterion[] = p.criteria.map((c) => {
      const entry = byKey.get(c.key) ?? null;
      const credit = criterionCredit(entry);
      // poids x % / 100 : 10 x 30 / 100 = 3 pile (10 x 0.3 donne 3.0000000000000004).
      return { key: c.key, label: labelOf(c.key), weight: c.weight, evidence: criterionEvidence(entry), credit, points: (c.weight * credit) / 100, entry };
    });
    const earned = Math.round(criteria.reduce((s, c) => s + c.points, 0));
    return { key: p.key, letter: p.letter, label: p.label, earned, max: BANT_MAX, level: bantLevel(earned), criteria };
  });
  const raw = pillars.reduce((s, p) => s + p.earned, 0);
  const capped = raw >= SCORE_THRESHOLDS.qualified && pillars.some((p) => p.earned < BANT_LOCK_MIN);
  const total = capped ? SCORE_THRESHOLDS.qualified - 1 : raw;
  return { total, band: scoreBand(total), capped, pillars };
}

// ─── Ce qui fait passer à la bande suivante ────────────────────────────────

export interface BandGapStep {
  key: KunaKey;
  label: string;
  pillar: BantKey;
  /** Points gagnés si ce critère devient confirmé (après les étapes précédentes). */
  gain: number;
  action: string;
}

export interface BandGap {
  target: ScoreBand | null;
  threshold: number | null;
  /** Critères à confirmer, dans l'ordre, jusqu'au seuil (3 au plus). */
  steps: BandGapStep[];
  /** true si les étapes listées suffisent à atteindre le seuil. */
  reaches: boolean;
}

/**
 * Plus court chemin vers la bande suivante : à chaque étape, le critère non
 * confirmé qui rapporte le plus (gain réel, verrou compris), jusqu'au seuil ou
 * 3 étapes. À égalité, le poids le plus fort.
 */
export function nextBandGap(kuna: KunaEntry[], maxSteps = 3): BandGap {
  const start = computeBantScore(kuna);
  const next = NEXT_BAND[start.band];
  if (!next) return { target: null, threshold: null, steps: [], reaches: true };

  const pillarOf = new Map<KunaKey, BantKey>();
  const weightOf = new Map<KunaKey, number>();
  for (const p of BANT_PILLARS) for (const c of p.criteria) { pillarOf.set(c.key, p.key); weightOf.set(c.key, c.weight); }

  let current = kuna.map((e) => ({ ...e }));
  let total = start.total;
  const steps: BandGapStep[] = [];
  while (total < next.threshold && steps.length < maxSteps) {
    let best: { key: KunaKey; gain: number; next: KunaEntry[] } | null = null;
    for (const key of BANT_SCORED_KEYS) {
      const entry = current.find((e) => e.key === key);
      if (entry?.status === "K" || steps.some((s) => s.key === key)) continue;
      const trial = entry
        ? current.map((e) => (e.key === key ? { ...e, status: "K" as const } : e))
        : [...current, { key, status: "K" as const, evidence: "", source: null, action: "" }];
      const gain = computeBantScore(trial).total - total;
      if (gain <= 0) continue;
      if (!best || gain > best.gain || (gain === best.gain && (weightOf.get(key) ?? 0) > (weightOf.get(best.key) ?? 0))) {
        best = { key, gain, next: trial };
      }
    }
    if (!best) break;
    const entry = kuna.find((e) => e.key === best!.key);
    steps.push({ key: best.key, label: labelOf(best.key), pillar: pillarOf.get(best.key)!, gain: best.gain, action: entry?.action ?? "" });
    current = best.next;
    total += best.gain;
  }
  return { target: next.band, threshold: next.threshold, steps, reaches: total >= next.threshold };
}

// ─── Passerelles avec DealScore ─────────────────────────────────────────────

/** Forme stockée dans deal_scores.score.components (une entrée par lettre). */
export function bantComponents(score: BantScore): { key: BantKey; name: string; earned: number; max: number; filled: boolean }[] {
  return score.pillars.map((p) => ({ key: p.key, name: p.label, earned: p.earned, max: p.max, filled: true }));
}

/** Un score stocké est-il déjà BANT (et pas l'ancien v1 à 7 composantes) ? */
export function isBantComponents(components: ReadonlyArray<{ key?: string }> | null | undefined): boolean {
  if (!components || components.length !== BANT_PILLARS.length) return false;
  return components.every((c, i) => c.key === BANT_PILLARS[i].key);
}

// ─── Texte pour les prompts (chat coach, outils CoachelloAI) ────────────────

/**
 * Score BANT en texte (français, comme les autres briefs) : total, bande,
 * lettres avec leurs critères, chemin vers la bande suivante, verrou. Les
 * `notes` sont les bant_notes de l'IA, rangées dans score.components.
 */
export function bantPromptText(kuna: KunaEntry[], notes: Partial<Record<string, string>> = {}): string {
  const s = computeBantScore(kuna);
  const evidenceFr: Record<CriterionEvidence, string> = {
    confirmed: "confirmé",
    stated: "dit, pas validé",
    assumed: "supposé par nous",
    unknown: "inconnu",
  };
  const lines = [
    `Score BANT (calculé en code depuis le KUNA, 25 pts par lettre ; un critère dit par le prospect mais pas validé est crédité de ${KUNA_CONFIDENCE.min} à ${KUNA_CONFIDENCE.max} % selon son assurance) : ${s.total}/100, ${SCORE_BAND_DISPLAY[s.band]} (seuils : ${SCORE_THRESHOLDS.medium} medium, ${SCORE_THRESHOLDS.high} high, ${SCORE_THRESHOLDS.qualified} Qualified opportunity = pipeline Sales).`,
    ...s.pillars.map((p) => {
      const crit = p.criteria
        .map((c) => `${c.label} ${evidenceFr[c.evidence]}${c.evidence === "stated" ? ` à ${c.credit} %` : ""} (${Number.isInteger(c.points) ? c.points : c.points.toFixed(1)}/${c.weight})`)
        .join(", ");
      const note = notes[p.key]?.trim();
      return `- ${p.label} ${p.earned}/${p.max}${note ? ` : ${note}` : ""} [${crit}]`;
    }),
  ];
  const gap = nextBandGap(kuna);
  if (gap.target && gap.steps.length > 0) {
    lines.push(`Pour passer en ${SCORE_BAND_DISPLAY[gap.target]} (${gap.threshold}) : ${gap.steps.map((st) => `${CRITERION_GOALS.fr[st.key] ?? st.label} (+${st.gain})`).join(", ")}${gap.reaches ? "" : ", puis d'autres critères"}.`);
  }
  if (s.capped) lines.push(`Plafonné à ${SCORE_THRESHOLDS.qualified - 1} : une lettre est sous ${BANT_LOCK_MIN}/25 (pas d'entrée au forecast avec un angle mort).`);
  lines.push(`Hors score : concurrence, sponsor exécutif, contacts actifs.`);
  return lines.join("\n");
}

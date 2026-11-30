// Qualification KUNA (deck "Deal Strategy Coachello") : types, assainissement
// de la sortie IA et calculs déterministes affichés dans la fiche deal.
// Module PUR (pas d'accès réseau ni d'env) : importable côté client et serveur.
//
// K = Known (confirmé par le prospect, sourcé), U = Unknown, N = Need to know
// (inconnu bloquant), A = Assumption (supposé sans confirmation, le vrai danger).

export const KUNA_DIMENSIONS = [
  { key: "budget", label: "Budget", hint: "Confirmed line and amount" },
  { key: "decision_date", label: "Decision date", hint: "Or deployment date" },
  { key: "economic_buyer", label: "Economic Buyer", hint: "Identified and met" },
  { key: "champion", label: "Champion strength", hint: "Can they reach the EB?" },
  { key: "approval_process", label: "Approval process", hint: "Who validates, who signs" },
  { key: "competition", label: "Competition", hint: "Mapped, not just named" },
  { key: "urgency", label: "Urgency trigger", hint: "Why now?" },
  { key: "org_context", label: "Org context", hint: "Internal changes" },
  { key: "target_population", label: "Target population", hint: "Who, how many, what goal" },
  { key: "exec_sponsor", label: "Executive sponsor", hint: "Someone on the exec committee" },
] as const;

export type KunaKey = (typeof KUNA_DIMENSIONS)[number]["key"];
export type KunaStatus = "K" | "U" | "N" | "A";

/**
 * Base d'une hypothèse (statut A) : "prospect" = dit par le prospect mais pas
 * validé (crédité selon `confidence` dans le score BANT), "internal" = déduit
 * par nous (champ CRM, interprétation : ne compte pas). Absent pour K, U et N.
 */
export type KunaBasis = "prospect" | "internal";

/**
 * Assurance d'un "A dit par le prospect" (décision du 30/11/2026) : l'IA la
 * gradue selon le ton, la précision et qui parle, en pourcentage par pas de 10,
 * borné à 20-80 (en dessous ce n'est pas vraiment dit, au-dessus c'est un K à
 * faire confirmer). Absente (KUNA d'avant) = 50, l'ancien crédit fixe.
 */
export const KUNA_CONFIDENCE = { min: 20, max: 80, step: 10, fallback: 50 } as const;

export interface KunaEntry {
  key: KunaKey;
  status: KunaStatus;
  basis?: KunaBasis;
  /** Seulement pour un A basis "prospect" : pourcentage 20-80 (pas de 10). */
  confidence?: number;
  evidence: string;
  source: string | null;
  action: string;
}

export const KUNA_STATUS_LABELS: Record<KunaStatus, string> = {
  K: "Known",
  U: "Unknown",
  N: "Need to know",
  A: "Assumption",
};

export const COMMITTEE_ROLES = [
  { key: "economic_buyer", label: "Economic Buyer" },
  { key: "champion", label: "Champion" },
  { key: "influencer", label: "Influencer" },
  { key: "end_user", label: "End user" },
  { key: "gatekeeper", label: "Gatekeeper" },
] as const;

export type CommitteeRole = (typeof COMMITTEE_ROLES)[number]["key"];
export type CommitteeStatus = "talked" | "known" | "unknown";

export interface CommitteeMember {
  role: CommitteeRole;
  name: string | null;
  title: string | null;
  status: CommitteeStatus;
}

export interface DealCommittee {
  members: CommitteeMember[];
  championIsGatekeeper: boolean;
}

export interface ActiveContact {
  email: string;
  name: string | null;
  lastInboundAt: string;
  via: "email" | "meeting";
}

export interface DealThreading {
  active: ActiveContact[];
  windowDays: number;
}

// Threading : contacts côté prospect "actifs" = ont envoyé un email loggé sur
// le deal ou assisté à un meeting Claap dans les 30 derniers jours. Calcul
// déterministe, vérifiable dans HubSpot et Claap. Partagé par la fiche deal
// (/api/deals/details) et le brief du chat coach.
export const THREAD_WINDOW_DAYS = 30;

const isInternalEmail = (email: string) => /@coachello\./i.test(email);

export function computeThreading(input: {
  inboundEmails: { from: string; name: string | null; at: number }[];
  meetings: { startedAt: string | null; participants: { email: string; name: string | null; attended?: boolean | null }[] | null }[];
  contactNameByEmail?: Map<string, string>;
  now?: number;
}): DealThreading {
  const since = (input.now ?? Date.now()) - THREAD_WINDOW_DAYS * 864e5;
  const byEmail = new Map<string, ActiveContact>();
  const mark = (email: string, name: string | null, at: number, via: ActiveContact["via"]) => {
    const key = email.toLowerCase();
    const iso = new Date(at).toISOString();
    const prev = byEmail.get(key);
    if (!prev || prev.lastInboundAt < iso) byEmail.set(key, { email: key, name: name || prev?.name || null, lastInboundAt: iso, via });
  };
  for (const e of input.inboundEmails) {
    if (e.from && !isInternalEmail(e.from) && e.at >= since) mark(e.from, e.name, e.at, "email");
  }
  for (const m of input.meetings) {
    const at = m.startedAt ? Date.parse(m.startedAt) : NaN;
    if (!Number.isFinite(at) || at < since) continue;
    for (const pt of m.participants ?? []) {
      if (pt?.email && pt.attended !== false && !isInternalEmail(pt.email)) mark(pt.email, pt.name, at, "meeting");
    }
  }
  // Noms : on préfère celui du contact HubSpot quand l'email correspond.
  return {
    windowDays: THREAD_WINDOW_DAYS,
    active: [...byEmail.values()]
      .map((a) => ({ ...a, name: input.contactNameByEmail?.get(a.email) || a.name }))
      .sort((a, b) => b.lastInboundAt.localeCompare(a.lastInboundAt)),
  };
}

const STATUSES: KunaStatus[] = ["K", "U", "N", "A"];
const COMMITTEE_STATUSES: CommitteeStatus[] = ["talked", "known", "unknown"];

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

// Base d'un A : celle donnée par l'IA, sinon déduite de la source (KUNA stockés
// avant le score BANT) : pas de source ou "CRM" = déduction interne.
function basisOf(status: KunaStatus, rawBasis: unknown, source: string | null): KunaBasis | undefined {
  if (status !== "A") return undefined;
  const b = str(rawBasis).toLowerCase();
  if (b === "prospect" || b === "internal") return b;
  return !source || /^crm\b/i.test(source) ? "internal" : "prospect";
}

// Assurance d'un A dit par le prospect : nombre ou chaîne, fraction (0,7)
// tolérée, arrondie au pas de 10 et bornée. Illisible = absente (repli 50).
function confidenceOf(raw: unknown): number | undefined {
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? parseFloat(raw.replace("%", "").replace(",", ".")) : NaN;
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const pct = n <= 1 ? n * 100 : n;
  const { min, max, step } = KUNA_CONFIDENCE;
  return Math.min(max, Math.max(min, Math.round(pct / step) * step));
}

// Sortie IA -> 10 entrées dans l'ordre canonique. null si l'IA n'a rien renvoyé
// d'exploitable (ancien format, JSON tronqué) : l'UI affiche alors "Rescore".
export function sanitizeKuna(raw: unknown): KunaEntry[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const byKey = new Map<string, Record<string, unknown>>();
  for (const item of raw) {
    if (item && typeof item === "object") {
      const k = str((item as Record<string, unknown>).key);
      if (k) byKey.set(k, item as Record<string, unknown>);
    }
  }
  if (byKey.size === 0) return null;
  return KUNA_DIMENSIONS.map(({ key }) => {
    const item = byKey.get(key) ?? {};
    const rawStatus = str(item.status).toUpperCase() as KunaStatus;
    const status: KunaStatus = STATUSES.includes(rawStatus) ? rawStatus : "U";
    const rawSource = str(item.source);
    const source = rawSource && rawSource.toLowerCase() !== "null" ? rawSource : null;
    const basis = basisOf(status, item.basis, source);
    const confidence = basis === "prospect" ? confidenceOf(item.confidence) : undefined;
    return {
      key,
      status,
      ...(basis ? { basis } : {}),
      ...(confidence !== undefined ? { confidence } : {}),
      evidence: str(item.evidence),
      source,
      action: str(item.action),
    };
  });
}

/**
 * Nombre de critères notés par le score BANT que l'IA a vraiment renvoyés
 * (clé et statut valides). Sous 8, le score n'est pas calculé : on garde le
 * précédent plutôt que d'écrire un chiffre fondé sur des trous.
 */
export function countScoredKunaEntries(raw: unknown, scoredKeys: readonly string[]): number {
  if (!Array.isArray(raw)) return 0;
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const k = str((item as Record<string, unknown>).key);
    const st = str((item as Record<string, unknown>).status).toUpperCase() as KunaStatus;
    if (scoredKeys.includes(k) && STATUSES.includes(st)) seen.add(k);
  }
  return seen.size;
}

export function sanitizeCommittee(raw: unknown): DealCommittee | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const list = Array.isArray(obj.members) ? obj.members : [];
  const byRole = new Map<string, Record<string, unknown>>();
  for (const m of list) {
    if (m && typeof m === "object") {
      const r = str((m as Record<string, unknown>).role);
      if (r) byRole.set(r, m as Record<string, unknown>);
    }
  }
  if (byRole.size === 0) return null;
  const members = COMMITTEE_ROLES.map(({ key }) => {
    const m = byRole.get(key) ?? {};
    const name = str(m.name);
    const title = str(m.title);
    const status = str(m.status) as CommitteeStatus;
    const validName = name && name.toLowerCase() !== "null" ? name : null;
    return {
      role: key,
      name: validName,
      title: title && title.toLowerCase() !== "null" ? title : null,
      // Sans nom, le rôle n'est pas identifié : "unknown" quoi qu'en dise l'IA.
      status: !validName ? "unknown" : COMMITTEE_STATUSES.includes(status) ? status : "known",
    } satisfies CommitteeMember;
  });
  return { members, championIsGatekeeper: obj.champion_is_gatekeeper === true };
}

// Garde-fou de cohérence : "EB identifié ET rencontré" ne peut pas être K si
// l'Economic Buyer du committee n'a jamais été rencontré (l'IA se contredit
// parfois entre les deux blocs). On rétrograde en A (supposé).
export function reconcileKunaWithCommittee(
  kuna: KunaEntry[] | null,
  committee: DealCommittee | null,
): KunaEntry[] | null {
  if (!kuna || !committee) return kuna;
  const eb = committee.members.find((m) => m.role === "economic_buyer");
  if (eb?.status === "talked") return kuna;
  // Nommé mais jamais rencontré = dit par le prospect (sans assurance notée :
  // repli à 50 %) ; sinon simple déduction.
  const basis: KunaBasis = eb?.status === "known" ? "prospect" : "internal";
  return kuna.map((e) => (e.key === "economic_buyer" && e.status === "K" ? { ...e, status: "A", basis } : e));
}

export function sanitizeGoLiveDate(raw: unknown): string | null {
  const s = str(raw);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  return Number.isNaN(new Date(s).getTime()) ? null : s;
}

export function kunaCounts(kuna: KunaEntry[]): Record<KunaStatus, number> {
  const c: Record<KunaStatus, number> = { K: 0, U: 0, N: 0, A: 0 };
  for (const e of kuna) c[e.status] += 1;
  return c;
}

export function kunaLabel(key: KunaKey): string {
  return KUNA_DIMENSIONS.find((d) => d.key === key)?.label ?? key;
}

// ─── Next move ─────────────────────────────────────────────────────────────
// Prochaine action produite par le scoring : une action courte, 2-3 étapes et
// le pourquoi, pour un bandeau lisible en tête de fiche (l'ancien texte libre
// faisait un paragraphe de 400 caractères).

export interface NextMove {
  action: string;
  by: string | null; // YYYY-MM-DD, seulement si une échéance est fondée
  steps: string[];
  why: string;
}

export function sanitizeNextMove(raw: unknown): NextMove | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const action = str(o.action);
  if (!action) return null;
  const steps = (Array.isArray(o.steps) ? o.steps : []).map(str).filter(Boolean).slice(0, 3);
  return { action, by: sanitizeGoLiveDate(o.by), steps, why: str(o.why) };
}

// Version texte pour les lecteurs de deal_scores.next_action (briefing, digest
// AE, leads marketing, liste).
export function flattenNextMove(m: NextMove): string {
  return m.steps.length > 0 ? `${m.action.replace(/[.\s]+$/, "")} : ${m.steps.join(" ; ")}` : m.action;
}

// ─── Threading ──────────────────────────────────────────────────────────────
// 3 contacts actifs pour tous les deals ; 2 = threading moyen (orange). Affiché
// dans le buying committee, hors score (convention CoachelloHQ, README). Le
// "Path to close" (budget, date, EB, threading) a été remplacé par le score
// BANT le 30/11/2026 (lib/deals/bant.ts).

export const TARGET_THREADS = 3;

export type ConditionLevel = "met" | "partial" | "missing";

export function threadsLevel(activeThreads: number): ConditionLevel {
  if (activeThreads >= TARGET_THREADS) return "met";
  return activeThreads === TARGET_THREADS - 1 ? "partial" : "missing";
}

// ─── Retroplanning ─────────────────────────────────────────────────────────
// Jalons calculés à rebours depuis le go-live (deck : décision J-30, validation
// interne J-14 avant décision ; démo, proposition et qualification espacées
// comme l'exemple MODEC du deck).

export interface RetroMilestone {
  date: string; // YYYY-MM-DD
  label: string;
  note: string;
  kind: "target" | "milestone";
  past: boolean;
}

const RETRO_STEPS: { offset: number; label: string; note: string }[] = [
  { offset: 30, label: "Final decision", note: "D-30 before go-live" },
  { offset: 44, label: "Internal validation", note: "D-14 before decision" },
  { offset: 54, label: "Demo with stakeholders", note: "EB and influencers in the room" },
  { offset: 64, label: "Proposal", note: "Sent after the EB is aligned" },
  { offset: 74, label: "Deep qualification", note: "Budget, process, people" },
];

export function retroplan(goLiveDate: string, now: Date = new Date()): RetroMilestone[] {
  const target = new Date(`${goLiveDate}T00:00:00Z`);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const today = iso(now);
  const out: RetroMilestone[] = [
    { date: goLiveDate, label: "Go-live", note: "First employees on Coachello", kind: "target", past: goLiveDate < today },
  ];
  for (const s of RETRO_STEPS) {
    const d = new Date(target.getTime() - s.offset * 864e5);
    out.push({ date: iso(d), label: s.label, note: s.note, kind: "milestone", past: iso(d) < today });
  }
  return out;
}

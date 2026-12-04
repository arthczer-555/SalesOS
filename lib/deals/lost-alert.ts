// Alerte "Closed lost" (demandée par Quentin, spécifiée par Gaëlle le 03/12/2026) :
// un message dans #15-closed-lost à chaque deal qui passe en Closed lost, dans les
// deux pipelines (Prospection et Sales).
//
// Balayage toutes les 10 min (closed-lost-alerts-scheduled), pas de webhook : on
// laisse au commercial le temps de saisir la raison, et une panne se rattrape
// toute seule (3 jours). Aucune écriture dans HubSpot.
//
// Règles :
//   - seulement les pertes postérieures à l'allumage du réglage deal_lost_post
//     (passer de off ou de test à on repart de zéro) : jamais les anciennes ;
//   - raison "Duplicate or error" : pas de message ;
//   - jusqu'au dimanche 6/12 : deal qui passe directement de To nurture à Closed
//     lost, pas de message (Gaëlle vide cette étape à la migration, environ 100 deals) ;
//   - raison pas encore saisie : on attend une heure avant d'envoyer "not filled in" ;
//   - plus de 8 pertes d'un coup (nettoyage, migration) : un seul message groupé ;
//   - cartes TEST et DEMO : toujours en DM à la personne qui teste (Arthur) ;
//   - analyse IA : celle de la fiche deal (deal_loss_analyses), relue, jamais
//     refaite ici. Réglage loss_auto_analysis = on : elle est lancée toute seule
//     (fonction de fond existante) et le message l'attend 30 min au plus. off : le
//     message reprend seulement une analyse déjà faite. Jamais sur un envoi groupé.
// Réglage : off = rien, test = tout chez Arthur, on = #15-closed-lost.

import { db } from "@/lib/db";
import { hubspotFetch, hubspotSearchAll } from "@/lib/hubspot";
import { loadCutoverState } from "@/lib/hubspot/cutover";
import { isProspectionPipeline, STAGE_IDS } from "@/lib/hubspot/pipeline-model";
import { hubspotDealUrl } from "@/lib/hubspot/urls";
import { testUserSlackId } from "@/lib/meetings/config";
import { stripEmDashes } from "@/lib/no-em-dash";
import { postMessage } from "@/lib/slack/api";
import type { LossAnalysis, LossSummary } from "./loss-analysis";

/** Canal créé par Arthur le 03/12/2026. Par ID : renommer le canal ne casse rien. */
export const LOST_CHANNEL_ID = "C0CNNJPVCJK";
export const LOST_CHANNEL_NAME = "15-closed-lost";
/** Valeur de closed_lost_reason__category_ qui ne donne pas de message (demande de Gaëlle). */
export const EXCLUDED_REASON = "Duplicate or error";
/** Date de sortie de l'étape To nurture (1090646192) : sert à ignorer la migration du 03/12 (environ 100 deals). */
const NURTURE_EXITED = "hs_v2_date_exited_1090646192";
/** Après la migration, une perte venue de To nurture est une vraie perte (54 des 100 dernières au 03/12). */
const NURTURE_IGNORED_BEFORE = Date.parse("2026-12-07T00:00:00+01:00");
const LOST_STAGE_IDS: string[] = [STAGE_IDS.prospectionLost, STAGE_IDS.salesLost];

const STORE_KEY = "deal_lost_alerts";
/** Laisse le temps de saisir les champs après le déplacement de la carte. */
const SETTLE_MS = 5 * 60_000;
/** Sans raison saisie, on attend jusqu'à une heure. */
const REASON_WAIT_MS = 60 * 60_000;
/** Au-delà de 3 jours, une perte manquée n'est plus annoncée. */
const LOOKBACK_MS = 3 * 864e5;
const KEEP_MS = 30 * 864e5;
/** Temps laissé à l'analyse IA ; ensuite le message part sans elle. */
const ANALYSIS_WAIT_MS = 30 * 60_000;
export const BULK_MAX = 8;
const BULK_LINES = 30;
const ERROR_ALERT_EVERY_MS = 24 * 3_600_000;

// ─── Lecture ────────────────────────────────────────────────────────────────

export interface LostDeal {
  id: string;
  name: string;
  ownerId: string | null;
  pipeline: "Prospection" | "Sales";
  /** Entrée dans l'étape Closed lost (ISO). */
  lostAt: string;
  amount: number | null;
  /** Valeur HubSpot de Closed Lost Reason (Category). */
  category: string | null;
  /** Son libellé ("Competitor won"). */
  categoryLabel: string | null;
  detail: string | null;
  reactivable: boolean | null;
  reactivationDate: string | null;
  /** Vidage de To nurture à la migration : passé directement de To nurture à Closed lost, avant le 7/12. */
  fromNurture: boolean;
}

type HsDeal = { id: string; properties: Record<string, string | null> };

async function categoryLabels(): Promise<Map<string, string>> {
  try {
    const p = await hubspotFetch<{ options?: { value: string; label: string }[] }>("/crm/v3/properties/deals/closed_lost_reason__category_");
    return new Map((p.options ?? []).map((o) => [o.value, o.label]));
  } catch (e) {
    console.warn("[lost-alert] reason labels unavailable, values shown as is:", errMsg(e));
    return new Map();
  }
}

/** Deals en Closed lost (Prospection et Sales) entrés dans l'étape depuis `since`. HubSpot illisible : l'erreur remonte. */
export async function readLostDeals(opts: { since: Date; ownerId?: string | null; max?: number }): Promise<LostDeal[]> {
  const filters: { propertyName: string; operator: string; value?: string; values?: string[] }[] = [
    { propertyName: "dealstage", operator: "IN", values: LOST_STAGE_IDS },
    { propertyName: "hs_v2_date_entered_current_stage", operator: "GTE", value: String(opts.since.getTime()) },
  ];
  if (opts.ownerId) filters.push({ propertyName: "hubspot_owner_id", operator: "EQ", value: opts.ownerId });
  const [rows, labels] = await Promise.all([
    hubspotSearchAll<HsDeal>(
      "deals",
      {
        filterGroups: [{ filters }],
        properties: ["dealname", "pipeline", "hubspot_owner_id", "amount", "hs_v2_date_entered_current_stage", "closed_lost_reason__category_", "closed_lost_reason", "reactivable", "reactivation_date", NURTURE_EXITED],
        sorts: [{ propertyName: "hs_v2_date_entered_current_stage", direction: "DESCENDING" }],
      },
      opts.max ?? 500,
    ),
    categoryLabels(),
  ]);
  return rows.flatMap((d) => {
    const p = d.properties;
    const at = p.hs_v2_date_entered_current_stage ? new Date(p.hs_v2_date_entered_current_stage) : null;
    if (!at || Number.isNaN(at.getTime())) return [];
    const category = p.closed_lost_reason__category_?.trim() || null;
    const amount = Number(p.amount);
    return [{
      id: d.id,
      name: (p.dealname ?? "").replace(/\s*-\s*New Deal\s*$/i, "").trim() || "Untitled deal",
      ownerId: p.hubspot_owner_id || null,
      pipeline: isProspectionPipeline(p.pipeline) ? ("Prospection" as const) : ("Sales" as const),
      lostAt: at.toISOString(),
      amount: p.amount && Number.isFinite(amount) && amount > 0 ? amount : null,
      category,
      categoryLabel: category ? labels.get(category) ?? category : null,
      detail: p.closed_lost_reason?.replace(/\s+/g, " ").trim() || null,
      reactivable: p.reactivable === "true" ? true : p.reactivable === "false" ? false : null,
      reactivationDate: p.reactivation_date?.slice(0, 10) || null,
      fromNurture: at.getTime() < NURTURE_IGNORED_BEFORE && !!p[NURTURE_EXITED] && Math.abs(Date.parse(p[NURTURE_EXITED]!) - at.getTime()) < 2 * 60_000,
    }];
  });
}

/** Noms des owners HubSpot (archivés compris : un deal perdu peut être celui d'une personne partie). */
export async function readOwnerNames(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const archived of [false, true]) {
    let after: string | undefined;
    do {
      const res = await hubspotFetch<{ results?: { id: string; firstName?: string; lastName?: string; email?: string }[]; paging?: { next?: { after?: string } } }>(
        `/crm/v3/owners?limit=200&archived=${archived}${after ? `&after=${after}` : ""}`,
      );
      for (const o of res.results ?? []) if (!out.has(o.id)) out.set(o.id, [o.firstName, o.lastName].filter(Boolean).join(" ").trim() || o.email || o.id);
      after = res.paging?.next?.after;
    } while (after);
  }
  return out;
}

// ─── Analyse IA (deal_loss_analyses, même donnée que la fiche deal) ─────────

export type AnalysisState = { status: "ready"; summary: LossSummary } | { status: "running" } | { status: "none" } | { status: "failed" };

/** État de l'analyse de CETTE perte : une analyse antérieure à la perte (deal rouvert puis reperdu) ne compte pas. */
export async function readLossAnalyses(deals: LostDeal[], now = new Date()): Promise<Map<string, AnalysisState>> {
  const out = new Map<string, AnalysisState>();
  for (let i = 0; i < deals.length; i += 100) {
    const chunk = deals.slice(i, i + 100);
    const { data, error } = await db.from("deal_loss_analyses").select("deal_id, status, analysis, updated_at").in("deal_id", chunk.map((d) => d.id));
    if (error) throw new Error(`deal_loss_analyses: ${error.message}`);
    for (const r of (data ?? []) as { deal_id: string; status: string; analysis: LossAnalysis | null; updated_at: string }[]) {
      const deal = chunk.find((d) => d.id === r.deal_id);
      if (!deal || Date.parse(r.updated_at) < Date.parse(deal.lostAt)) continue;
      if (r.status === "done" && r.analysis?.summary) out.set(r.deal_id, { status: "ready", summary: r.analysis.summary });
      // Analyse d'avant le résumé court : comme s'il n'y en avait pas.
      else if (r.status === "done") out.set(r.deal_id, { status: "none" });
      else if (r.status === "error") out.set(r.deal_id, { status: "failed" });
      else if (now.getTime() - Date.parse(r.updated_at) < ANALYSIS_WAIT_MS) out.set(r.deal_id, { status: "running" });
      else out.set(r.deal_id, { status: "failed" });
    }
  }
  for (const d of deals) if (!out.has(d.id)) out.set(d.id, { status: "none" });
  return out;
}

async function requestAnalysis(dealId: string, start: (dealId: string) => Promise<void>): Promise<void> {
  const { error } = await db.from("deal_loss_analyses").upsert(
    { deal_id: dealId, status: "analyzing", error_message: null, updated_at: new Date().toISOString(), trigger_source: "reconcile" },
    { onConflict: "deal_id" },
  );
  if (error) throw new Error(`deal_loss_analyses: ${error.message}`);
  await start(dealId);
}

// ─── Rendu Slack (anglais, un champ par ligne) ──────────────────────────────

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const DETAIL_MAX = 500;
const cut = (s: string) => (s.length > DETAIL_MAX ? `${s.slice(0, DETAIL_MAX).trimEnd()}...` : s);

export function formatDay(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

const dealLink = (d: LostDeal, label: string) => {
  const url = hubspotDealUrl(d.id);
  return url ? `<${url}|${esc(label)}>` : esc(label);
};

/**
 * Une seule ligne, très courte : pourquoi, puis réactivable et comment. Seulement
 * ce qui est prouvé par un extrait des échanges (sanitizeLossSummary) ; sinon on
 * dit que ce n'est pas prouvé, avec le dernier signe du prospect (compté en code).
 */
export function aiLine(ai: AnalysisState | undefined): string | null {
  if (!ai || ai.status === "none") return null;
  if (ai.status !== "ready") return `*CoachelloAI:* analysis not available`;
  const s = ai.summary;
  const signal = s.lastProspectSignal ? ` Last sign from the prospect: ${formatDay(s.lastProspectSignal)}.` : "";
  const why = s.why ? `${s.why.replace(/[.\s]+$/, "")}.` : `Reason not proven by our exchanges.${signal}`;
  const react = s.reactivable === "yes" ? ` Reactivable: yes${s.how ? `, ${s.how}` : ""}.` : s.reactivable === "no" ? " Reactivable: no." : "";
  // Entre guillemets (demande d'Arthur) : ceux du texte deviennent des apostrophes.
  return `*CoachelloAI:* "${esc((why + react).replace(/["\u201c\u201d]/g, "'"))}"`;
}

/** `ai` absent : pas de ligne IA (réglage éteint et aucune analyse, carte de test). */
export function renderLostDeal(d: LostDeal, owner: string | null, banner: "preview" | "test_card" | null = null, ai?: AnalysisState): string {
  const lines: string[] = [];
  if (banner === "preview") lines.push(`:test_tube: Test · would be posted in #${LOST_CHANNEL_NAME}`);
  if (banner === "test_card") lines.push(":test_tube: TEST card · only sent to you");
  lines.push(`:x: *Closed lost:* *${dealLink(d, d.name)}*`);
  lines.push(`*Owner:* ${owner ? esc(owner) : "not set"}`);
  lines.push(`*Pipeline:* ${d.pipeline}`);
  lines.push(`*Lost reason:* ${d.categoryLabel ? esc(d.categoryLabel) : ":warning: not filled in"}`);
  if (d.detail) lines.push(`*Details:* ${esc(cut(d.detail))}`);
  lines.push(`*Reactivable:* ${d.reactivable === null ? "not filled in" : d.reactivable ? "Yes" : "No"}`);
  if (d.reactivationDate) lines.push(`*Reactivation date:* ${formatDay(d.reactivationDate)}`);
  else if (d.reactivable) lines.push(`*Reactivation date:* not filled in`);
  const line = aiLine(ai);
  if (line) lines.push(line);
  const url = hubspotDealUrl(d.id);
  if (url) lines.push(`<${url}|Open in HubSpot →>`);
  return stripEmDashes(lines.join("\n"));
}

/** Beaucoup de pertes d'un coup : un seul message, une ligne par deal. */
export function renderLostBulk(deals: LostDeal[], owners: Map<string, string>, banner: "preview" | null = null): string {
  const lines: string[] = [];
  if (banner) lines.push(`:test_tube: Test · would be posted in #${LOST_CHANNEL_NAME}`);
  lines.push(`:x: *${deals.length} deals moved to Closed lost*`);
  for (const d of deals.slice(0, BULK_LINES)) {
    lines.push(`• ${dealLink(d, d.name)} (${d.pipeline}), ${esc((d.ownerId && owners.get(d.ownerId)) || "no owner")}: ${esc(d.categoryLabel ?? "no reason")}`);
  }
  if (deals.length > BULK_LINES) lines.push(`• ... and ${deals.length - BULK_LINES} more in HubSpot`);
  return stripEmDashes(lines.join("\n"));
}

// ─── État (guide_defaults.deal_lost_alerts) ─────────────────────────────────

export interface LostAlertState {
  mode: "test" | "on" | null;
  /** Rien d'antérieur n'est annoncé. */
  since: string | null;
  /** "<dealId>:<entrée en perte>" -> date de traitement. */
  handled: Record<string, string>;
  lastErrorAlertAt?: string | null;
  /** Analyse IA demandée : "<dealId>:<entrée en perte>" -> date de la demande (une seule par perte). */
  requested: Record<string, string>;
}

async function loadState(): Promise<LostAlertState> {
  const { data, error } = await db.from("guide_defaults").select("content").eq("key", STORE_KEY).maybeSingle();
  if (error) throw new Error(`guide_defaults (${STORE_KEY}): ${error.message}`);
  const s = data?.content ? (JSON.parse(data.content as string) as Partial<LostAlertState>) : {};
  return { mode: s.mode ?? null, since: s.since ?? null, handled: s.handled ?? {}, lastErrorAlertAt: s.lastErrorAlertAt ?? null, requested: s.requested ?? {} };
}

async function saveState(s: LostAlertState): Promise<void> {
  const { error } = await db.from("guide_defaults").upsert({ key: STORE_KEY, content: JSON.stringify(s) }, { onConflict: "key" });
  if (error) throw new Error(`guide_defaults (${STORE_KEY}): ${error.message}`);
}

export const lossKey = (d: LostDeal) => `${d.id}:${d.lostAt}`;

// ─── Choix (pur) ────────────────────────────────────────────────────────────

// Plus large que isTestDealName (qui autorise des ÉCRITURES) : "TEST3 ..." compte aussi ici.
export const isTestCard = (d: LostDeal) => /^(TEST\d*|DEMO)\b/.test(d.name);

export interface LostPlan {
  /** À annoncer, de la plus ancienne à la plus récente. */
  post: LostDeal[];
  testCards: LostDeal[];
  /** Traitées sans message (doublon, ou perte d'avant l'allumage). */
  skip: LostDeal[];
  /** Trop récentes, ou raison pas encore saisie : au prochain passage. */
  wait: LostDeal[];
}

export function planLostAlerts(deals: LostDeal[], opts: { since: Date; handled: Record<string, string>; now: Date }): LostPlan {
  const plan: LostPlan = { post: [], testCards: [], skip: [], wait: [] };
  for (const d of [...deals].sort((a, b) => a.lostAt.localeCompare(b.lostAt))) {
    if (opts.handled[lossKey(d)]) continue;
    const at = Date.parse(d.lostAt);
    const age = opts.now.getTime() - at;
    if (at < opts.since.getTime() || d.category === EXCLUDED_REASON || d.fromNurture) plan.skip.push(d);
    else if (age < SETTLE_MS || (!d.category && age < REASON_WAIT_MS)) plan.wait.push(d);
    else if (isTestCard(d)) plan.testCards.push(d);
    else plan.post.push(d);
  }
  return plan;
}

// ─── Envoi ──────────────────────────────────────────────────────────────────

export interface LostAlertResult { mode: "off" | "test" | "on"; posted: number; grouped: number; testCards: number; skipped: number; waiting: number; analysesStarted: number; errors: string[] }

/** `startAnalysis` lance l'analyse en fond (fonction Netlify) ; absent, aucune analyse n'est lancée. */
export async function runLostAlerts(opts: { now?: Date; startAnalysis?: (dealId: string) => Promise<void> } = {}): Promise<LostAlertResult> {
  const now = opts.now ?? new Date();
  const cutover = await loadCutoverState();
  const mode = cutover.values.deal_lost_post;
  const result: LostAlertResult = { mode, posted: 0, grouped: 0, testCards: 0, skipped: 0, waiting: 0, analysesStarted: 0, errors: [] };
  const state = await loadState();

  if (mode === "off") {
    if (state.mode !== null) await saveState({ ...state, mode: null, since: null });
    return result;
  }

  // Point de départ : l'instant du dernier changement du réglage (journal des réglages), sinon maintenant.
  const lastChange = [...cutover.history].reverse().find((h) => h.key === "deal_lost_post" && h.to === mode)?.at ?? null;
  const since = state.mode === mode && state.since ? (lastChange && lastChange > state.since ? lastChange : state.since) : lastChange ?? now.toISOString();
  const handled = Object.fromEntries(Object.entries(state.handled).filter(([, at]) => now.getTime() - Date.parse(at) < KEEP_MS));
  const requested = Object.fromEntries(Object.entries(state.requested).filter(([, at]) => now.getTime() - Date.parse(at) < KEEP_MS));
  const next: LostAlertState = { ...state, mode, since, handled, requested };

  const from = new Date(Math.max(Date.parse(since), now.getTime() - LOOKBACK_MS));
  const plan = planLostAlerts(await readLostDeals({ since: from }), { since: new Date(since), handled, now });

  // Analyse IA : demandée dès que la raison est connue, puis attendue. Pas d'analyse
  // sur un nettoyage en masse (coût, et le message groupé ne l'affiche pas).
  const analyses = new Map<string, AnalysisState>();
  if (plan.post.length + plan.wait.length <= BULK_MAX) {
    const auto = cutover.values.loss_auto_analysis === "on";
    const candidates = [...plan.post, ...plan.wait.filter((d) => d.category && !isTestCard(d))];
    for (const [id, s] of candidates.length ? await readLossAnalyses(candidates, now) : []) analyses.set(id, s);
    for (const d of candidates) {
      if (!auto || !opts.startAnalysis || analyses.get(d.id)?.status !== "none" || requested[lossKey(d)]) continue;
      requested[lossKey(d)] = now.toISOString();
      try {
        await requestAnalysis(d.id, opts.startAnalysis);
        analyses.set(d.id, { status: "running" });
        result.analysesStarted++;
      } catch (e) {
        // Le message partira sans analyse : une panne de l'IA ne bloque jamais l'alerte.
        analyses.set(d.id, { status: "failed" });
        console.error("[lost-alert] analysis not started:", d.id, errMsg(e));
      }
    }
    const isRunning = (d: LostDeal) => analyses.get(d.id)?.status === "running";
    plan.wait.push(...plan.post.filter(isRunning));
    plan.post = plan.post.filter((d) => !isRunning(d));
  }
  result.skipped = plan.skip.length;
  result.waiting = plan.wait.length;
  const todo = [...plan.post, ...plan.testCards];
  for (const d of [...todo, ...plan.skip]) handled[lossKey(d)] = now.toISOString();
  // Réservation AVANT l'envoi : un passage interrompu ne renvoie rien en double.
  await saveState(next);
  if (!todo.length) return result;

  const release = (deals: LostDeal[], e: unknown) => {
    for (const d of deals) delete handled[lossKey(d)];
    result.errors.push(errMsg(e));
    console.error("[lost-alert]", errMsg(e));
  };
  const dm = await testUserSlackId();

  try {
    const owners = await readOwnerNames();
    const ownerOf = (d: LostDeal) => (d.ownerId ? owners.get(d.ownerId) ?? null : null);

    for (const d of plan.testCards) {
      try {
        if (!dm) throw new Error("test recipient (Arthur) not found on Slack");
        await postMessage({ channel: dm, text: renderLostDeal(d, ownerOf(d), "test_card") });
        result.testCards++;
      } catch (e) {
        release([d], e);
      }
    }
    if (plan.post.length) {
      let channel: string | null = null;
      try {
        channel = mode === "on" ? LOST_CHANNEL_ID : dm;
        if (!channel) throw new Error("test recipient (Arthur) not found on Slack");
      } catch (e) {
        release(plan.post, e);
      }
      const banner = mode === "test" ? "preview" : null;
      if (channel && plan.post.length > BULK_MAX) {
        try {
          await postMessage({ channel, text: renderLostBulk(plan.post, owners, banner) });
          result.grouped = plan.post.length;
        } catch (e) {
          release(plan.post, e);
        }
      } else if (channel) {
        for (const d of plan.post) {
          try {
            await postMessage({ channel, text: renderLostDeal(d, ownerOf(d), banner, analyses.get(d.id)) });
            result.posted++;
          } catch (e) {
            release([d], e);
          }
        }
      }
    }
  } catch (e) {
    release(todo, e);
  }

  // Un échec est signalé à Arthur, une fois par jour au plus (le balayage réessaie toutes les 10 min).
  const alerted = next.lastErrorAlertAt ? Date.parse(next.lastErrorAlertAt) : 0;
  if (result.errors.length && dm && now.getTime() - alerted > ERROR_ALERT_EVERY_MS) {
    await postMessage({ channel: dm, text: `:warning: *Closed lost alert not sent*\n${esc([...new Set(result.errors)].join("\n"))}` }).catch(() => null);
    next.lastErrorAlertAt = now.toISOString();
  }
  if (result.errors.length) await saveState(next);
  return result;
}

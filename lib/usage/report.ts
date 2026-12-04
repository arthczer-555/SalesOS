/**
 * Bilan de consommation Claude à partir de `usage_logs` : lecture paginée de
 * TOUTES les lignes d'une période (Supabase plafonne à 1000 lignes par requête,
 * ce qui tronquait l'ancienne page admin à ~10 jours) puis agrégation par
 * feature produit (groupe) -> appel (clé feature) -> personne.
 *
 * Utilisé par la page /admin/logs, le bilan Slack mensuel
 * (lib/usage/monthly-slack.ts) et l'outil get_ai_usage : mêmes chiffres partout.
 */

import { db } from "@/lib/db";
import { describeFeature, UNLABELED_KEY, type FeatureGroup } from "./catalog";
import { estimateCostUsd, isPricedModel, normalizeModel } from "./pricing";

export type UsageRow = {
  id: string;
  user_id: string | null;
  model: string;
  feature: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  created_at: string;
};

export const SYSTEM_USER_KEY = "__system__";
export const SYSTEM_USER_LABEL = "System (crons, webhooks)";

const PAGE = 1000;
const MAX_ROWS = 200_000;
const BASE_COLUMNS = "id, user_id, model, feature, input_tokens, output_tokens, created_at";

function isMissingCacheColumn(error: { code?: string; message?: string }): boolean {
  return error.code === "42703" || error.code === "PGRST204" || /cache_(read|write)_tokens/.test(error.message ?? "");
}

/**
 * Lit toutes les lignes de [from, to[ (to absent = maintenant), éventuellement
 * d'un seul utilisateur. Tolère l'absence des colonnes cache (migration
 * usage_logs_cache_tokens.sql pas encore appliquée).
 */
export async function fetchUsageRows(opts: {
  from: Date;
  to?: Date;
  userId?: string;
}): Promise<{ ok: true; rows: UsageRow[] } | { ok: false; error: string }> {
  let withCache = true;
  const rows: UsageRow[] = [];
  let offset = 0;
  while (offset < MAX_ROWS) {
    let q = db
      .from("usage_logs")
      .select(withCache ? `${BASE_COLUMNS}, cache_read_tokens, cache_write_tokens` : BASE_COLUMNS)
      .gte("created_at", opts.from.toISOString());
    if (opts.to) q = q.lt("created_at", opts.to.toISOString());
    if (opts.userId) q = q.eq("user_id", opts.userId);
    const { data, error } = await q.order("created_at", { ascending: true }).order("id", { ascending: true }).range(offset, offset + PAGE - 1);
    if (error) {
      if (withCache && offset === 0 && isMissingCacheColumn(error)) {
        withCache = false;
        continue;
      }
      return { ok: false, error: error.message };
    }
    const page = (data ?? []) as unknown as Partial<UsageRow>[];
    for (const r of page) {
      rows.push({
        id: String(r.id),
        user_id: r.user_id ?? null,
        model: r.model ?? "unknown",
        feature: r.feature ?? null,
        input_tokens: r.input_tokens ?? 0,
        output_tokens: r.output_tokens ?? 0,
        cache_read_tokens: r.cache_read_tokens ?? 0,
        cache_write_tokens: r.cache_write_tokens ?? 0,
        created_at: r.created_at ?? "",
      });
    }
    if (page.length < PAGE) break;
    offset += PAGE;
  }
  return { ok: true, rows };
}

export type Totals = {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
};

export type FeatureUser = { id: string; name: string; calls: number; costUsd: number };

export type FeatureStat = Totals & {
  key: string;
  label: string;
  description: string;
  group: FeatureGroup;
  models: string[];
  users: FeatureUser[];
};

export type GroupStat = Totals & { group: FeatureGroup; features: FeatureStat[]; users: FeatureUser[] };

export type UserStat = Totals & {
  id: string;
  name: string;
  lastSeen: string;
  groups: { group: FeatureGroup; calls: number; costUsd: number }[];
  features: { key: string; label: string; group: FeatureGroup; calls: number; costUsd: number }[];
};

export type UsageReport = {
  from: string;
  to: string;
  totals: Totals;
  groups: GroupStat[];
  users: UserStat[];
  /** Modèles absents du tableau de prix (facturés au tarif de repli). */
  unpricedModels: string[];
};

function emptyTotals(): Totals {
  return { calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 };
}

function add(t: Totals, r: UsageRow, cost: number) {
  t.calls++;
  t.inputTokens += r.input_tokens;
  t.outputTokens += r.output_tokens;
  t.cacheReadTokens += r.cache_read_tokens;
  t.cacheWriteTokens += r.cache_write_tokens;
  t.costUsd += cost;
}

function bump<K>(map: Map<K, { calls: number; costUsd: number }>, key: K, cost: number) {
  const cur = map.get(key) ?? { calls: 0, costUsd: 0 };
  cur.calls++;
  cur.costUsd += cost;
  map.set(key, cur);
}

const byCost = <T extends { costUsd: number }>(a: T, b: T) => b.costUsd - a.costUsd;

export function buildUsageReport(
  rows: UsageRow[],
  userNames: Map<string, string>,
  range: { from: Date; to: Date },
): UsageReport {
  const totals = emptyTotals();
  const unpriced = new Set<string>();
  const nameOf = (id: string) => (id === SYSTEM_USER_KEY ? SYSTEM_USER_LABEL : userNames.get(id) ?? id);

  type FeatureAcc = Totals & { info: ReturnType<typeof describeFeature>; models: Set<string>; users: Map<string, { calls: number; costUsd: number }> };
  const features = new Map<string, FeatureAcc>();
  const groupUsers = new Map<FeatureGroup, Map<string, { calls: number; costUsd: number }>>();
  type UserAcc = Totals & { lastSeen: string; groups: Map<FeatureGroup, { calls: number; costUsd: number }>; features: Map<string, { calls: number; costUsd: number }> };
  const users = new Map<string, UserAcc>();

  for (const r of rows) {
    const cost = estimateCostUsd(r);
    if (!isPricedModel(r.model)) unpriced.add(normalizeModel(r.model));
    add(totals, r, cost);

    const info = describeFeature(r.feature);
    const userKey = r.user_id ?? SYSTEM_USER_KEY;

    const f = features.get(info.key) ?? { ...emptyTotals(), info, models: new Set<string>(), users: new Map() };
    add(f, r, cost);
    f.models.add(normalizeModel(r.model));
    bump(f.users, userKey, cost);
    features.set(info.key, f);

    const gu = groupUsers.get(info.group) ?? new Map();
    bump(gu, userKey, cost);
    groupUsers.set(info.group, gu);

    const u = users.get(userKey) ?? { ...emptyTotals(), lastSeen: r.created_at, groups: new Map(), features: new Map() };
    add(u, r, cost);
    if (r.created_at > u.lastSeen) u.lastSeen = r.created_at;
    bump(u.groups, info.group, cost);
    bump(u.features, info.key, cost);
    users.set(userKey, u);
  }

  const toUsers = (m: Map<string, { calls: number; costUsd: number }>): FeatureUser[] =>
    [...m.entries()].map(([id, v]) => ({ id, name: nameOf(id), ...v })).sort(byCost);

  const groups = new Map<FeatureGroup, GroupStat>();
  for (const f of features.values()) {
    const stat: FeatureStat = {
      calls: f.calls,
      inputTokens: f.inputTokens,
      outputTokens: f.outputTokens,
      cacheReadTokens: f.cacheReadTokens,
      cacheWriteTokens: f.cacheWriteTokens,
      costUsd: f.costUsd,
      key: f.info.key,
      label: f.info.label,
      description: f.info.description,
      group: f.info.group,
      models: [...f.models].sort(),
      users: toUsers(f.users),
    };
    const g = groups.get(stat.group) ?? { ...emptyTotals(), group: stat.group, features: [], users: toUsers(groupUsers.get(stat.group) ?? new Map()) };
    g.calls += stat.calls;
    g.inputTokens += stat.inputTokens;
    g.outputTokens += stat.outputTokens;
    g.cacheReadTokens += stat.cacheReadTokens;
    g.cacheWriteTokens += stat.cacheWriteTokens;
    g.costUsd += stat.costUsd;
    g.features.push(stat);
    groups.set(stat.group, g);
  }
  for (const g of groups.values()) g.features.sort(byCost);

  const userStats: UserStat[] = [...users.entries()]
    .map(([id, u]) => ({
      id,
      name: nameOf(id),
      calls: u.calls,
      inputTokens: u.inputTokens,
      outputTokens: u.outputTokens,
      cacheReadTokens: u.cacheReadTokens,
      cacheWriteTokens: u.cacheWriteTokens,
      costUsd: u.costUsd,
      lastSeen: u.lastSeen,
      groups: [...u.groups.entries()].map(([group, v]) => ({ group, ...v })).sort(byCost),
      features: [...u.features.entries()]
        .map(([key, v]) => {
          const info = describeFeature(key === UNLABELED_KEY ? null : key);
          return { key, label: info.label, group: info.group, ...v };
        })
        .sort(byCost),
    }))
    .sort(byCost);

  return {
    from: range.from.toISOString(),
    to: range.to.toISOString(),
    totals,
    groups: [...groups.values()].sort(byCost),
    users: userStats,
    unpricedModels: [...unpriced].sort(),
  };
}

/** Noms affichables des utilisateurs (name, sinon email). Deux comptes au même
 *  nom (ex. deux comptes Clerk d'une même personne) sont distingués par leur
 *  email, sinon le bilan afficherait deux lignes identiques. */
export async function loadUserNames(): Promise<Map<string, string>> {
  const { data } = await db.from("users").select("id, name, email");
  const users = (data ?? []).map((u) => {
    const email = (u.email as string | null) ?? "";
    const name = ((u.name as string | null) ?? "").replace(/\s+/g, " ").trim();
    return { id: u.id as string, name: name || email || (u.id as string), email };
  });
  const count = new Map<string, number>();
  for (const u of users) count.set(u.name, (count.get(u.name) ?? 0) + 1);
  return new Map(users.map((u) => [u.id, (count.get(u.name) ?? 0) > 1 && u.email ? `${u.name} (${u.email})` : u.name]));
}

export async function loadUsageReport(opts: {
  from: Date;
  to?: Date;
  userId?: string;
}): Promise<{ ok: true; report: UsageReport; rows: UsageRow[] } | { ok: false; error: string }> {
  const to = opts.to ?? new Date();
  const [fetched, names] = await Promise.all([fetchUsageRows({ ...opts, to }), loadUserNames()]);
  if (!fetched.ok) return fetched;
  return { ok: true, report: buildUsageReport(fetched.rows, names, { from: opts.from, to }), rows: fetched.rows };
}

// ── Périodes (UTC, comme la facturation Anthropic) ─────────────────────────

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** "YYYY-MM" (type gabarit : ne réduit pas un `string` à `never` dans la branche fausse). */
export type MonthKey = `${number}-${number}`;

export function isMonthKey(v: unknown): v is MonthKey {
  return typeof v === "string" && MONTH_RE.test(v);
}

/** "2026-11" -> [1er nov 00:00 UTC, 1er déc 00:00 UTC[ */
export function monthRange(month: string): { from: Date; to: Date } {
  const m = MONTH_RE.exec(month);
  if (!m) throw new Error(`Invalid month: ${month}`);
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  return { from: new Date(Date.UTC(y, mo, 1)), to: new Date(Date.UTC(y, mo + 1, 1)) };
}

export function monthKey(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function previousMonthKey(month: string): string {
  const { from } = monthRange(month);
  return monthKey(new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() - 1, 1)));
}

export function monthLabel(month: string): string {
  return monthRange(month).from.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
}

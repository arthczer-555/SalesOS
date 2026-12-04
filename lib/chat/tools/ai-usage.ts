/**
 * get_ai_usage : ce que coûtent les appels Claude de CoachelloHQ, par feature
 * produit, par appel et par personne. Mêmes chiffres que /admin/logs et que le
 * bilan Slack mensuel d'Arthur (lib/usage/report.ts, tarifs lib/usage/pricing.ts) :
 * aucun recalcul à part.
 *
 * Accès (règle commune de viewer.ts) : un admin voit tout le monde, crons
 * compris ; un non-admin seulement ses propres appels. Source agents :
 * "ai_usage".
 */

import type Anthropic from "@anthropic-ai/sdk";
import { PRICING_NOTE } from "@/lib/usage/pricing";
import { isMonthKey, loadUsageReport, monthKey, monthRange, type FeatureUser } from "@/lib/usage/report";
import { viewer } from "./viewer";
import type { ToolModule } from "./types";

const round = (v: number) => Math.round(v * 100) / 100;

const defs: Anthropic.Tool[] = [
  {
    name: "get_ai_usage",
    description:
      "Coût des appels Claude (API Anthropic) faits par CoachelloHQ, comme sur la page Admin > Logs & Usage et dans le bilan Slack mensuel : total en dollars, nombre d'appels et tokens, découpés par feature produit (CoachelloAI, Agents, Clients, Sales Coach, Deals, New meetings #1y, Inbound leads #1a, Prospecting, Signals, Marketing, Watch List, Org chart, Briefing, RAG Insights), puis par appel à l'intérieur de chaque feature (une feature en fait souvent plusieurs, ex. Sales Coach : choix du deal, barrière meeting interne, analyse, récap) et par personne ('System' = crons et webhooks). Période : un mois (month = 'YYYY-MM', mois UTC) ou les N derniers jours (days) ; par défaut le mois en cours jusqu'à maintenant. Un admin voit tous les utilisateurs, un non-admin seulement ses propres appels (scope dans la réponse). Coût ESTIMÉ à partir des logs aux prix publics Anthropic (écriture cache 1,25x, lecture cache au prix du modèle, Batch API -50 %), pas la facture Anthropic : les appels faits hors CoachelloHQ (Claude Code, autres apps sur la même clé) n'y sont pas. Recopie les montants renvoyés, ne les recalcule pas.",
    input_schema: {
      type: "object" as const,
      properties: {
        month: { type: "string", description: "Mois UTC au format YYYY-MM (ex. 2026-11). Exclusif avec days." },
        days: { type: "integer", description: "Les N derniers jours (1 à 365). Exclusif avec month." },
      },
      required: [],
    },
  },
];

const handlers: ToolModule["handlers"] = {
  get_ai_usage: async (input, ctx) => {
    ctx.onProgress("Reading the AI usage logs...");
    const me = await viewer(ctx);

    let from: Date;
    let to: Date;
    let period: string;
    if (input.month !== undefined && input.month !== null && input.month !== "") {
      if (!isMonthKey(input.month)) return "Paramètre month invalide : attendu YYYY-MM (ex. 2026-11).";
      ({ from, to } = monthRange(input.month));
      period = `month ${input.month} (UTC)`;
    } else if (typeof input.days === "number") {
      const days = Math.min(365, Math.max(1, Math.round(input.days)));
      to = new Date();
      from = new Date(to.getTime() - days * 86_400_000);
      period = `last ${days} days`;
    } else {
      to = new Date();
      ({ from } = monthRange(monthKey(to)));
      period = `current month to date (${monthKey(to)}, UTC)`;
    }
    if (to > new Date()) to = new Date();

    const loaded = await loadUsageReport({ from, to, userId: me.isAdmin ? undefined : ctx.userId });
    if (!loaded.ok) return `Logs d'usage illisibles (base CoachelloHQ, table usage_logs) : ${loaded.error}. Ne donne aucun chiffre de coût.`;
    const r = loaded.report;

    const users = (list: FeatureUser[]) => (me.isAdmin ? list.map((u) => ({ name: u.name, calls: u.calls, cost_usd: round(u.costUsd) })) : undefined);

    return JSON.stringify({
      source: "CoachelloHQ usage_logs (one row per Claude call), same figures as Admin > Logs & Usage and the monthly Slack report",
      pricing: PRICING_NOTE,
      scope: me.isAdmin ? "all users and system calls (crons, webhooks)" : "your own calls only (non-admin)",
      period,
      from: r.from,
      to: r.to,
      total: {
        cost_usd: round(r.totals.costUsd),
        calls: r.totals.calls,
        input_tokens: r.totals.inputTokens,
        cache_read_tokens: r.totals.cacheReadTokens,
        cache_write_tokens: r.totals.cacheWriteTokens,
        output_tokens: r.totals.outputTokens,
      },
      by_feature: r.groups.map((g) => ({
        feature: g.group,
        cost_usd: round(g.costUsd),
        calls: g.calls,
        calls_detail: g.features.map((f) => ({
          key: f.key,
          label: f.label,
          what_it_does: f.description,
          cost_usd: round(f.costUsd),
          calls: f.calls,
          models: f.models,
          users: users(f.users),
        })),
        users: users(g.users),
      })),
      by_person: me.isAdmin
        ? r.users.map((u) => ({
            name: u.name,
            cost_usd: round(u.costUsd),
            calls: u.calls,
            last_call: u.lastSeen,
            top_calls: u.features.slice(0, 5).map((f) => ({ label: f.label, feature: f.group, cost_usd: round(f.costUsd), calls: f.calls })),
          }))
        : undefined,
      unpriced_models: r.unpricedModels.length > 0 ? r.unpricedModels : undefined,
      not_covered: "Calls made outside CoachelloHQ (Claude Code, claude -p batches on the subscription, other apps sharing the API key) and the real Anthropic invoice.",
    });
  },
};

export const aiUsageTools: ToolModule = { defs, handlers };

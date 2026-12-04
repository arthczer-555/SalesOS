/**
 * get_closed_lost_deals : les deals passés en Closed lost, comme l'alerte Slack
 * #15-closed-lost (lib/deals/lost-alert.ts) : même lecture HubSpot, mêmes champs.
 *
 * Accès : par défaut les deals de l'utilisateur ; un admin peut viser un owner ou
 * toute l'équipe, un non-admin ne voit que les siens. Source agents : "hubspot".
 */

import type Anthropic from "@anthropic-ai/sdk";
import { EXCLUDED_REASON, isTestCard, readLossAnalyses, readLostDeals, readOwnerNames } from "@/lib/deals/lost-alert";
import { hubspotDealUrl } from "@/lib/hubspot/urls";
import { viewer } from "./viewer";
import type { ToolModule } from "./types";

const MAX_DEALS = 200;

const defs: Anthropic.Tool[] = [
  {
    name: "get_closed_lost_deals",
    description:
      `Deals passés en Closed lost dans les deux pipelines de vente (Prospection et Sales), du plus récent au plus ancien : mêmes champs que l'alerte Slack #15-closed-lost. Pour chaque deal : owner, pipeline, date d'entrée en Closed lost, montant, raison (Closed Lost Reason (Category)), raison détaillée saisie par le commercial, reactivable (true / false / null si non saisi), date de réactivation saisie dans HubSpot, résumé CoachelloAI de la perte quand il existe (why, reactivable, how : seulement ce qui est prouvé par un extrait des échanges, sinon null ou unclear), lien. Source : HubSpot en direct, analyses de perte de CoachelloHQ. La raison "${EXCLUDED_REASON}" est exclue par défaut, comme dans l'alerte (excluded_duplicates dit combien). Ne couvre pas : le pipeline Customer Success (churn), les cartes TEST et DEMO, ni le plan de relance (get_lost_deals_to_reopen). Accès : par défaut les deals de l'utilisateur ; un admin peut viser un owner ou toute l'équipe.`,
    input_schema: {
      type: "object" as const,
      properties: {
        days: { type: "number", description: "Fenêtre en jours (défaut 30, max 365)." },
        my_deals_only: { type: "boolean", description: "Défaut true : deals de l'utilisateur. false = toute l'équipe (admin uniquement)." },
        owner_id: { type: "string", description: "Owner HubSpot visé (admin uniquement), résolu depuis la liste d'équipe du contexte." },
        include_duplicates: { type: "boolean", description: `Inclure la raison "${EXCLUDED_REASON}" (défaut false).` },
      },
      required: [],
    },
  },
];

const handlers: ToolModule["handlers"] = {
  get_closed_lost_deals: async (input, ctx) => {
    const days = Math.min(365, Math.max(1, Math.round(typeof input.days === "number" ? input.days : 30)));
    const asked = typeof input.owner_id === "string" ? input.owner_id.trim() : "";
    if (asked && !/^\d+$/.test(asked)) return JSON.stringify({ error: "owner_id doit être l'id HubSpot numérique de l'owner." });
    const wantsTeam = input.my_deals_only === false && !asked;
    if ((wantsTeam || (asked && asked !== ctx.userOwnerId)) && !(await viewer(ctx)).isAdmin) {
      return JSON.stringify({ error: "Accès refusé : un non-admin ne voit que ses propres deals perdus." });
    }
    const ownerId = wantsTeam ? null : asked || ctx.userOwnerId;
    if (!wantsTeam && !ownerId) return JSON.stringify({ error: "Aucun owner HubSpot relié à cet utilisateur : précise owner_id ou my_deals_only = false (admin)." });
    ctx.onProgress("Reading closed lost deals…");
    try {
      const [rows, owners] = await Promise.all([readLostDeals({ since: new Date(Date.now() - days * 864e5), ownerId, max: 1000 }), readOwnerNames()]);
      const real = rows.filter((d) => !isTestCard(d));
      const kept = input.include_duplicates === true ? real : real.filter((d) => d.category !== EXCLUDED_REASON);
      const shown = kept.slice(0, MAX_DEALS);
      const analyses = await readLossAnalyses(shown);
      return JSON.stringify({
        days,
        total: kept.length,
        excluded_duplicates: real.length - kept.length,
        ...(rows.length >= 1000 ? { warning: "Plus de 1000 deals perdus dans la fenêtre : total incomplet, réduis days." } : {}),
        deals: shown.map((d) => ({
          deal_id: d.id,
          name: d.name,
          owner: d.ownerId ? owners.get(d.ownerId) ?? null : null,
          pipeline: d.pipeline,
          lost_at: d.lostAt,
          amount_eur: d.amount,
          reason: d.categoryLabel,
          detailed_reason: d.detail,
          reactivable: d.reactivable,
          reactivation_date: d.reactivationDate,
          ai_analysis: ((a) => (a?.status === "ready" ? { why: a.summary.why, why_quote: a.summary.whyQuote, reactivable: a.summary.reactivable, how: a.summary.how, last_prospect_signal: a.summary.lastProspectSignal } : null))(analyses.get(d.id)),
          link: hubspotDealUrl(d.id),
        })),
        ...(kept.length > MAX_DEALS ? { truncated: `${MAX_DEALS} deals les plus récents affichés sur ${kept.length}.` } : {}),
      });
    } catch (e) {
      return JSON.stringify({ error: `Deals perdus illisibles : ${e instanceof Error ? e.message : "erreur"}` });
    }
  },
};

export const closedLostTools: ToolModule = { defs, handlers };

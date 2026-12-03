/**
 * get_pipeline_review : la pipeline review d'un AE (message Slack privé envoyé
 * après le scoring de masse du 1er et du 15), recalculée en direct par la même
 * fonction que le message (lib/deals/pipeline-review.ts) : mêmes deals, mêmes
 * chiffres. Seule la phrase d'action du message (écrite par l'IA) n'y est pas ;
 * le Next move du scoring est renvoyé à la place.
 *
 * Accès : par défaut les deals de l'utilisateur ; un admin peut viser un owner,
 * un non-admin ne voit que les siens. Source agents : "hubspot".
 */

import type Anthropic from "@anthropic-ai/sdk";
import { CLOSE_POINTS, FRAGILE_BELOW, loadPipelineReviews, QUIET_DAYS, type ReviewDeal } from "@/lib/deals/pipeline-review";
import { parisToday } from "./period";
import { viewer } from "./viewer";
import type { ToolModule } from "./types";

const defs: Anthropic.Tool[] = [
  {
    name: "get_pipeline_review",
    description:
      `Pipeline review d'un commercial : le contenu du message Slack privé que CoachelloHQ envoie aux AE après le scoring de masse (1er et 15 du mois), recalculé en direct. Résumé de ses cartes ouvertes par colonne (Prospection : R1 scheduled, scoping, high, medium, low ; Sales : nombre et montant), niveaux de score montés ou descendus depuis le scoring précédent, critère BANT qui manque le plus souvent, cartes sans score, puis 3 rubriques de 3 deals au plus (un deal n'apparaît qu'une fois, "more" = combien d'autres) : fragile_in_sales (pipeline Sales, score sous ${FRAGILE_BELOW}, critères manquants), close_to_next_column (Prospection, ${CLOSE_POINTS} points ou moins de la colonne suivante, critère à confirmer et points gagnés), no_contact (aucun contact depuis ${QUIET_DAYS} jours et rien de planifié dans HubSpot). Utilise-le pour "ma pipeline review", "quels deals travailler en priorité". Source : HubSpot en direct + scores CoachelloHQ. Ne couvre pas : To nurture, deals fermés, pipeline Customer Success, cartes TEST et DEMO ; un contact ou un rendez-vous non enregistré dans HubSpot est invisible. Pour un seul deal : get_deal_qualification. Accès : par défaut les deals de l'utilisateur ; un admin peut viser un owner.`,
    input_schema: {
      type: "object" as const,
      properties: {
        owner_id: { type: "string", description: "Owner HubSpot visé (admin uniquement), résolu depuis la liste d'équipe du contexte. Défaut : l'utilisateur." },
      },
      required: [],
    },
  },
];

const base = () => process.env.NEXT_PUBLIC_APP_URL || process.env.URL || "";

const dealOut = (d: ReviewDeal) => ({
  deal_id: d.id,
  name: d.name,
  stage: d.stageLabel,
  score: d.score,
  amount_eur: d.amount,
  next_move: d.nextMove ? { action: d.nextMove.action, steps: d.nextMove.steps } : null,
  link: `${base()}/deals?dealId=${d.id}`,
});

const handlers: ToolModule["handlers"] = {
  get_pipeline_review: async (input, ctx) => {
    const asked = typeof input.owner_id === "string" ? input.owner_id.trim() : "";
    if (asked && !/^\d+$/.test(asked)) return JSON.stringify({ error: "owner_id doit être l'id HubSpot numérique de l'owner." });
    if (asked && asked !== ctx.userOwnerId && !(await viewer(ctx)).isAdmin) {
      return JSON.stringify({ error: "Accès refusé : un non-admin ne voit que sa propre pipeline review." });
    }
    const ownerId = asked || ctx.userOwnerId;
    if (!ownerId) return JSON.stringify({ error: "Aucun owner HubSpot relié à cet utilisateur : précise owner_id (admin)." });
    ctx.onProgress("Reading the pipeline review…");
    try {
      const r = (await loadPipelineReviews({ ownerIds: [ownerId], runDate: parisToday() })).get(ownerId);
      if (!r) return JSON.stringify({ error: "Pipeline review illisible." });
      return JSON.stringify({
        owner_id: ownerId,
        prospection: r.prospection,
        sales: { total: r.sales.total, amount_eur: r.sales.amount, without_amount: r.sales.withoutAmount },
        score_levels_changed: r.changes,
        biggest_gap: r.biggestGap,
        not_scored: r.notScored,
        fragile_in_sales: { deals: r.fragile.items.map((i) => ({ ...dealOut(i.deal), missing: i.missing })), more: r.fragile.more },
        close_to_next_column: {
          deals: r.close.items.map((i) => ({ ...dealOut(i.deal), points_missing: i.pointsMissing, next_column: i.target, blocked_by: i.blockedBy, to_confirm: i.step })),
          more: r.close.more,
        },
        no_contact: { deals: r.quiet.items.map((i) => ({ ...dealOut(i.deal), days_without_contact: i.days })), more: r.quiet.more },
      });
    } catch (e) {
      return JSON.stringify({ error: `Pipeline review illisible : ${e instanceof Error ? e.message : "erreur"}` });
    }
  },
};

export const pipelineReviewTools: ToolModule = { defs, handlers };

/**
 * get_deal_qualification : la qualification d'un deal telle que la fiche /deals
 * l'affiche (score BANT /100 par lettre, Next move, KUNA, buying committee,
 * threading, récaps Claap). Même calcul que la fiche et que le brief du chat
 * coach (lib/deals/coach-brief.ts) : rien n'est recalculé ici.
 * Source agents : "hubspot" (lib/agents/tools.ts).
 */

import type Anthropic from "@anthropic-ai/sdk";
import { buildDealCoachBrief } from "@/lib/deals/coach-brief";
import type { ToolModule } from "./types";

const defs: Anthropic.Tool[] = [
  {
    name: "get_deal_qualification",
    description:
      "Qualification d'un deal HubSpot telle que la page Deals de CoachelloHQ l'affiche : topo en une phrase de l'en-tête de fiche (offre AI, Hybrid ou Human, où en est le deal, point décisif ; écrit par le scoring, absent tant que le deal n'a pas été rescoré depuis le 04/12/2026), score de qualification BANT /100 (Budget, Authority, Need, Timeline, 25 pts chacun, calculé en code depuis le KUNA ; seuils 40 Opportunity medium, 60 high, 80 Qualified opportunity = pipeline Sales), le détail de chaque lettre, ce qu'il faut confirmer pour passer à la bande suivante, le score en service écrit dans HubSpot, Next move (action, échéance, étapes, pourquoi), KUNA sur 10 dimensions (K connu, U inconnu, N bloquant, A supposé dit par le prospect, crédité de 20 à 80 % selon son assurance, ou déduit par nous, avec preuve et action), buying committee, contacts actifs sur 30 jours, récaps des derniers meetings Claap. Ces informations viennent du scoring de CoachelloHQ, pas de propriétés HubSpot. Ne couvre pas : concurrence, sponsor exécutif et threading dans le score (affichés, non notés). Trouve d'abord l'id du deal avec search_deals ou get_deals.",
    input_schema: {
      type: "object" as const,
      properties: {
        deal_id: { type: "string", description: "Id HubSpot du deal." },
      },
      required: ["deal_id"],
    },
  },
];

const handlers: ToolModule["handlers"] = {
  get_deal_qualification: async (input, ctx) => {
    const dealId = typeof input.deal_id === "string" ? input.deal_id.trim() : "";
    if (!/^\d+$/.test(dealId)) return JSON.stringify({ error: "deal_id doit être l'id HubSpot numérique du deal." });
    ctx.onProgress("Reading deal qualification…");
    try {
      return await buildDealCoachBrief(dealId, { withMethod: false });
    } catch (e) {
      return JSON.stringify({ error: `Qualification illisible : ${e instanceof Error ? e.message : "erreur"}` });
    }
  },
};

export const dealQualificationTools: ToolModule = { defs, handlers };

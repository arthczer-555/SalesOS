/**
 * get_account_meetings : tous les meetings Claap analysés sur un compte, tels
 * que la fiche deal de CoachelloHQ les affiche (vue "Meetings on this
 * account") : type de meeting, note de coaching /10, score du deal avant et
 * après chaque meeting, bande, rattachement. Même lib que l'écran
 * (lib/deals/account-meetings.ts), rien n'est recalculé ici. Expose aussi la
 * décision "meeting sans carte" (lib/sales-coach/no-deal.ts) des meetings que
 * le Sales Coach n'a pas pu rattacher.
 * Accès : celui de la page Deals et du Sales Coach (toute l'équipe voit les
 * deals et les meetings), comme get_deal_qualification.
 * Sources agents : "hubspot" et "claap" (lib/agents/tools.ts).
 */

import type Anthropic from "@anthropic-ai/sdk";
import { db } from "@/lib/db";
import { hubspotFetch } from "@/lib/hubspot";
import { loadAccountMeetings } from "@/lib/deals/account-meetings";
import { noDealCheckSummary, type NoDealCheck } from "@/lib/sales-coach/no-deal-labels";
import type { ToolModule } from "./types";

const defs: Anthropic.Tool[] = [
  {
    name: "get_account_meetings",
    description:
      "Tous les meetings Claap analysés par le Sales Coach de CoachelloHQ sur un compte (société HubSpot), toutes ses cartes confondues, du plus récent au plus ancien : date, titre, type de meeting (Discovery R1, Demo, Negotiation, Health check...), note de coaching /10, ce que le meeting a changé au score de qualification du deal (avant -> après, delta, bande Opportunity low/medium/high/Qualified opportunity, appliqué ou en attente de confirmation), carte concernée avec son pipeline actuel et comment le meeting y a été rattaché, résumé du récap. Pipeline : une même carte naît en Prospection (R1 scheduled, créée par le commercial à la prise du R1, puis Scoping et Opportunity, où la bande du score décide de la colonne) et passe dans le pipeline Sales à 80 (forecast) ; en Sales le score est suivi mais ne déplace plus la carte. Mêmes chiffres que la vue \"Meetings on this account\" de la fiche deal. Inclut les meetings que le Sales Coach n'a rattachés à aucune carte, avec ce qui a été fait sur Slack (rien, ou un message aux commerciaux) et pourquoi. Ne couvre pas : les meetings sans enregistrement Claap, les appels et emails HubSpot ; le changement de score par meeting n'est enregistré que depuis le 30/11/2026 (avant : score après le meeting seulement quand le parcours de la carte l'a écrit, depuis le 25/11). Donne deal_id, company_id ou company_name.",
    input_schema: {
      type: "object" as const,
      properties: {
        deal_id: { type: "string", description: "Id HubSpot d'un deal du compte (la société primaire de la carte est utilisée)." },
        company_id: { type: "string", description: "Id HubSpot de la société." },
        company_name: { type: "string", description: "Nom de la société, si aucun id n'est connu (recherche HubSpot, premier résultat)." },
      },
    },
  },
];

/** Sociétés HubSpot qui correspondent au nom (5 au plus : un compte a souvent des doublons, ex. "Boeing" et "The Boeing Company"). */
async function companiesByName(name: string): Promise<{ id: string; name: string | null }[]> {
  const res = await hubspotFetch<{ results?: { id: string; properties?: { name?: string | null } }[] }>("/crm/v3/objects/companies/search", "POST", {
    query: name,
    properties: ["name"],
    limit: 5,
  });
  return (res.results ?? []).map((c) => ({ id: String(c.id), name: c.properties?.name ?? null }));
}

const handlers: ToolModule["handlers"] = {
  get_account_meetings: async (input, ctx) => {
    const dealId = typeof input.deal_id === "string" ? input.deal_id.trim() : "";
    const companyId = typeof input.company_id === "string" ? input.company_id.trim() : "";
    const companyName = typeof input.company_name === "string" ? input.company_name.trim() : "";
    if (dealId && !/^\d+$/.test(dealId)) return JSON.stringify({ error: "deal_id doit être l'id HubSpot numérique du deal." });
    if (companyId && !/^\d+$/.test(companyId)) return JSON.stringify({ error: "company_id doit être l'id HubSpot numérique de la société." });
    ctx.onProgress("Reading the account's meetings…");
    try {
      let matched: { id: string; name: string | null }[] = [];
      if (!dealId && !companyId && companyName) {
        matched = await companiesByName(companyName);
        if (!matched.length) return JSON.stringify({ error: `Aucune société HubSpot trouvée pour "${companyName}".` });
      }
      if (!dealId && !companyId && !matched.length) return JSON.stringify({ error: "Donne deal_id, company_id ou company_name." });
      const result = await loadAccountMeetings({ dealId: dealId || null, companyId: companyId || null, companyIds: matched.map((c) => c.id) });
      const matchedCompany = matched[0] ?? null;

      // Décision Slack des meetings sans carte (colonne absente = rien à dire).
      const awaitingIds = result.meetings.filter((m) => m.status === "awaiting_manual_deal").map((m) => m.id);
      const checks = new Map<string, NoDealCheck>();
      if (awaitingIds.length) {
        const { data } = await db.from("sales_coach_analyses").select("id, no_deal_check").in("id", awaitingIds);
        for (const r of (data ?? []) as { id: string; no_deal_check: NoDealCheck | null }[]) if (r.no_deal_check) checks.set(r.id, r.no_deal_check);
      }

      return JSON.stringify({
        company: { ids: result.companyIds, name: result.companyName ?? matchedCompany?.name ?? null },
        ...(matched.length > 1 ? { companies_matched_by_name: matched } : {}),
        deal_ids: result.dealIds,
        count: result.meetings.length,
        coverage: result.coverage,
        meetings: result.meetings.map((m) => ({
          id: m.id,
          date: m.startedAt,
          title: m.title,
          status: m.status === "awaiting_manual_deal" ? "not analyzed: no card linked" : "analyzed",
          deal: m.dealId ? { id: m.dealId, name: m.dealName, pipeline: m.dealPipeline, closed: m.dealClosed } : null,
          audience: m.audience,
          meeting_kind: m.kindLabel ?? m.kind,
          coaching_score_10: m.coachingScore,
          deal_score: m.scoreChange
            ? {
                before: m.scoreChange.before,
                after: m.scoreChange.after,
                delta: m.scoreChange.delta,
                band: m.scoreChange.bandLabel,
                band_changed: m.scoreChange.bandChanged,
                status: m.scoreChange.status,
                source: m.scoreChange.source === "history" ? "score history (after only)" : "recorded at the meeting",
              }
            : null,
          linked_by: m.matchLabel,
          recap_summary: m.recapSummary,
          external_participants: m.externalParticipants,
          recorder: m.recorderEmail,
          slack_when_no_card: checks.has(m.id) ? noDealCheckSummary(checks.get(m.id)) : undefined,
          link: `/sales-coach?id=${m.id}`,
        })),
      });
    } catch (e) {
      return JSON.stringify({ error: `Meetings du compte illisibles : ${e instanceof Error ? e.message : "erreur"}` });
    }
  },
};

export const accountMeetingsTools: ToolModule = { defs, handlers };

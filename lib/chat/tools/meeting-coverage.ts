/**
 * get_meeting_coverage : les trous entre meetings Claap et cartes HubSpot, lus
 * par lib/sales-coach/coverage.ts (même lecture que le récap Slack du lundi à
 * Arthur) : meetings sans carte, meetings rattachés à une carte perdue avant
 * le meeting, R1 passés sans meeting Claap sur la carte, analyses à relancer.
 * Rien n'est recalculé ni écrit.
 *
 * Accès (règle commune de lib/chat/tools/viewer.ts) : un admin voit tout ; un
 * non-admin ne voit que les meetings dont il est propriétaire ou participant,
 * et les R1 des cartes dont il est owner. Sources agents : "hubspot" et "claap".
 */

import type Anthropic from "@anthropic-ai/sdk";
import { buildCoverageReport } from "@/lib/sales-coach/coverage";
import type { ToolModule } from "./types";
import { viewer } from "./viewer";

const defs: Anthropic.Tool[] = [
  {
    name: "get_meeting_coverage",
    description:
      "Trous entre les meetings Claap et les cartes HubSpot, calculés par CoachelloHQ (même lecture que le récap Slack du lundi) : (1) meetings Claap des 30 derniers jours restés sans carte, avec la décision de la vérification automatique (vente prospect certaine et commerciaux prévenus, partenaire, client, fournisseur, pas jugé) ; (2) meetings des 30 derniers jours rattachés à une carte déjà perdue (Closed lost) avant le meeting, avec la carte ouverte de la même société s'il y en a une (doublon probable) ; (3) cartes Prospection dont le R1 (r1_date) est passé depuis moins de 7 jours sans meeting Claap rattaché à la carte (R1 reporté, non enregistré, ou meeting resté sans carte) ; (4) analyses Sales Coach des 7 derniers jours à relancer (erreur, bloquée, incomplète, meeting de vente sans transcription). Source : CoachelloHQ (analyses Sales Coach) et HubSpot (état actuel des cartes, r1_date). Ne couvre pas : les meetings non enregistrés sur Claap, les meetings internes, les cartes Sales sans r1_date. Un non-admin ne voit que ses meetings et ses cartes.",
    input_schema: { type: "object" as const, properties: {}, required: [] },
  },
];

const handlers: ToolModule["handlers"] = {
  get_meeting_coverage: async (_input, ctx) => {
    ctx.onProgress("Checking Claap meetings against HubSpot cards…");
    const v = await viewer(ctx);
    const report = await buildCoverageReport({ id: ctx.userId, email: ctx.userEmail ?? "", is_admin: v.isAdmin, hubspotOwnerId: ctx.userOwnerId });
    return JSON.stringify({
      source: "CoachelloHQ (analyses Sales Coach) + HubSpot (état actuel des cartes)",
      scope: v.isAdmin ? "all meetings (admin)" : "your meetings and cards",
      ...report,
      ...(report.errors.length ? { warning: "Une source est illisible : les listes concernées peuvent être incomplètes, ce n'est pas une absence de trou." } : {}),
    });
  },
};

export const meetingCoverageTools: ToolModule = { defs, handlers };

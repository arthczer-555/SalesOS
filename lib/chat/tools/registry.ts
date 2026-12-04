/**
 * Registre des outils de CoachelloAI : fusionne les modules par famille en un
 * tableau de définitions (ordre déterministe et stable, important pour le
 * prompt caching) + un dispatcher d'exécution.
 *
 * LECTURE SEULE sur Notion : ce registre ne contient (et ne doit jamais
 * contenir) aucun outil d'écriture Notion. Cf. plan §6.3.
 */

import type Anthropic from "@anthropic-ai/sdk";
import { hubspotTools } from "./hubspot";
import { slackTools } from "./slack";
import { gmailTools } from "./gmail";
import { driveTools } from "./drive";
import { billingTools } from "./billing";
import { revenueKpisTools } from "./revenue-kpis";
import { linkedinTools } from "./linkedin";
import { claapTools } from "./claap";
import { webTools } from "./web";
import { notionTools } from "./notion";
import { loadGuideTools } from "./load-guide";
import { clientsTools } from "./clients";
import { invoicesTools } from "./invoices";
import { revenuePlanTools } from "./revenue-plan";
import { salesActivityTools } from "./sales-activity";
import { slackFeedsTools } from "./slack-feeds";
import { lostDealsTools } from "./lost-deals";
import { dealQualificationTools } from "./deal-qualification";
import { teamPotTools } from "./team-pot";
import { improvementPlanTools } from "./improvement-plan";
import { pipelineSyncTools } from "./pipeline-sync";
import { meetingAnnouncementsTools } from "./meeting-announcements";
import { accountMeetingsTools } from "./account-meetings";
import { pipelineReviewTools } from "./pipeline-review";
import { callUpdatesTools } from "./call-updates";
import { closedLostTools } from "./closed-lost";
import { aiUsageTools } from "./ai-usage";
import { meetingCoverageTools } from "./meeting-coverage";
import type { ToolContext, ToolHandler, ToolModule } from "./types";

// Outils qui ÉCRIVENT quelque part (envoi, création, modification). Exclus des
// agents (lib/agents/tools.ts : la livraison est faite par le moteur) et du
// serveur MCP (lib/mcp/tools.ts : lecture seule). Tout futur outil d'écriture
// ajouté à un module DOIT être déclaré ici, sinon il fuit dans ces surfaces.
export const WRITE_TOOLS: ReadonlySet<string> = new Set(["send_slack_message"]);

// Ordre stable : ne pas réordonner sans raison (chaque changement d'ordre
// invalide le cache Anthropic de tous les utilisateurs).
export const MODULES: readonly ToolModule[] = [
  loadGuideTools,
  hubspotTools,
  billingTools,
  revenueKpisTools,
  claapTools,
  slackTools,
  gmailTools,
  driveTools,
  notionTools,
  linkedinTools,
  webTools,
  // Ajouté en fin : tout nouveau module se met ICI, pour ne pas décaler les
  // définitions déjà cachées côté Anthropic.
  clientsTools,
  invoicesTools,
  revenuePlanTools,
  salesActivityTools,
  slackFeedsTools,
  lostDealsTools,
  dealQualificationTools,
  teamPotTools,
  pipelineSyncTools,
  meetingAnnouncementsTools,
  accountMeetingsTools,
  pipelineReviewTools,
  callUpdatesTools,
  closedLostTools,
  aiUsageTools,
  meetingCoverageTools,
];

// Modules réservés aux Agents : leurs handlers sont exécutables (les agents
// passent par executeTool), mais leurs définitions ne sont PAS dans TOOLS,
// donc CoachelloAI (chat web et Slack) ne les voit pas. L'outil vérifie en
// plus ctx.surface. Branchés sur une source dans lib/agents/tools.ts.
const AGENT_ONLY_MODULES = [improvementPlanTools];

export const TOOLS: Anthropic.Tool[] = MODULES.flatMap((m) => m.defs);

const HANDLERS: Record<string, ToolHandler> = Object.assign({}, ...[...MODULES, ...AGENT_ONLY_MODULES].map((m) => m.handlers));

export async function executeTool(
  name: string,
  input: Record<string, unknown>,
  ctx: ToolContext
): Promise<string> {
  const handler = HANDLERS[name];
  if (!handler) return "Outil inconnu.";
  return handler(input, ctx);
}

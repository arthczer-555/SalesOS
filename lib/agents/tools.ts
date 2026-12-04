/**
 * Outils donnés à un agent à l'exécution : les MÊMES modules que CoachelloAI
 * (lib/chat/tools/), filtrés par les sources cochées. Un nouvel outil ajouté à
 * un module est donc disponible pour les agents sans rien toucher ici.
 *
 * Toujours inclus : load_guide (le cerveau de CoachelloAI, conventions HubSpot,
 * revenue, etc.). Toujours exclus : les outils d'écriture (WRITE_TOOLS du
 * registre, aujourd'hui send_slack_message). L'agent ne poste
 * jamais lui-même, c'est lib/agents/slack.ts qui livre le message final à la
 * destination configurée : un agent ne peut pas écrire ailleurs que là où son
 * owner l'a décidé.
 */

import type Anthropic from "@anthropic-ai/sdk";
import { hubspotTools } from "@/lib/chat/tools/hubspot";
import { slackTools } from "@/lib/chat/tools/slack";
import { gmailTools } from "@/lib/chat/tools/gmail";
import { driveTools } from "@/lib/chat/tools/drive";
import { billingTools } from "@/lib/chat/tools/billing";
import { revenueKpisTools } from "@/lib/chat/tools/revenue-kpis";
import { linkedinTools } from "@/lib/chat/tools/linkedin";
import { claapTools } from "@/lib/chat/tools/claap";
import { webTools } from "@/lib/chat/tools/web";
import { notionTools } from "@/lib/chat/tools/notion";
import { loadGuideTools } from "@/lib/chat/tools/load-guide";
import { clientsTools } from "@/lib/chat/tools/clients";
import { invoicesTools } from "@/lib/chat/tools/invoices";
import { revenuePlanTools } from "@/lib/chat/tools/revenue-plan";
import { salesActivityTools } from "@/lib/chat/tools/sales-activity";
import { slackFeedsTools } from "@/lib/chat/tools/slack-feeds";
import { lostDealsTools } from "@/lib/chat/tools/lost-deals";
import { dealQualificationTools } from "@/lib/chat/tools/deal-qualification";
import { teamPotTools } from "@/lib/chat/tools/team-pot";
import { improvementPlanTools } from "@/lib/chat/tools/improvement-plan";
import { pipelineSyncTools } from "@/lib/chat/tools/pipeline-sync";
import { meetingAnnouncementsTools } from "@/lib/chat/tools/meeting-announcements";
import { accountMeetingsTools } from "@/lib/chat/tools/account-meetings";
import { pipelineReviewTools } from "@/lib/chat/tools/pipeline-review";
import { callUpdatesTools } from "@/lib/chat/tools/call-updates";
import { closedLostTools } from "@/lib/chat/tools/closed-lost";
import { aiUsageTools } from "@/lib/chat/tools/ai-usage";
import { meetingCoverageTools } from "@/lib/chat/tools/meeting-coverage";
import type { ToolModule } from "@/lib/chat/tools/types";
import { WRITE_TOOLS } from "@/lib/chat/tools/registry";
import type { AgentSourceKey } from "./sources";

const MODULES_BY_SOURCE: Record<AgentSourceKey, ToolModule[]> = {
  hubspot: [hubspotTools, salesActivityTools, lostDealsTools, dealQualificationTools, pipelineSyncTools, meetingAnnouncementsTools, accountMeetingsTools, pipelineReviewTools, callUpdatesTools, closedLostTools, meetingCoverageTools],
  clients: [clientsTools],
  revenue: [billingTools, revenueKpisTools, invoicesTools, revenuePlanTools, teamPotTools],
  claap: [claapTools, accountMeetingsTools, callUpdatesTools, meetingCoverageTools],
  slack: [slackTools, slackFeedsTools, meetingAnnouncementsTools],
  gmail: [gmailTools],
  drive: [driveTools],
  // Réservé aux agents : absent de CoachelloAI (registry.ts, AGENT_ONLY_MODULES).
  improvement_plan: [improvementPlanTools],
  notion: [notionTools],
  linkedin: [linkedinTools],
  web: [webTools],
  ai_usage: [aiUsageTools],
};

/**
 * Définitions d'outils pour un agent (load_guide en tête, ordre stable).
 * `noGmail` : agent envoyé à une audience, son créateur ne doit pas faire lire
 * la boîte d'un collègue.
 */
export function toolsForSources(sources: AgentSourceKey[], opts: { noGmail?: boolean } = {}): Anthropic.Tool[] {
  const allowed = opts.noGmail ? sources.filter((s) => s !== "gmail") : sources;
  const modules: ToolModule[] = [loadGuideTools, ...allowed.flatMap((s) => MODULES_BY_SOURCE[s] ?? [])];
  const seen = new Set<string>();
  const tools: Anthropic.Tool[] = [];
  for (const m of modules) {
    for (const def of m.defs) {
      if (WRITE_TOOLS.has(def.name) || seen.has(def.name)) continue;
      seen.add(def.name);
      tools.push(def);
    }
  }
  return tools;
}

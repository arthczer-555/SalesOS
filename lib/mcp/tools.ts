/**
 * Outils exposés par le serveur MCP CoachelloHQ (app/api/mcp) : LECTURE SEULE.
 * Plan : __documentation/mcp-coachellohq-plan.md.
 *
 * Règle : tous les modules du registre CoachelloAI (MODULES), moins
 *  - les modules génériques, doublons des connecteurs Claude.ai (Slack, Gmail,
 *    Drive, Notion) ou de capacités natives du client (web), et LinkedIn
 *    (crédits BrightData à chaque appel) ;
 *  - les outils d'écriture (WRITE_TOOLS du registre).
 * Liste d'exclusion plutôt que d'autorisation : un nouveau module propre à
 * CoachelloHQ, ajouté en fin de MODULES, arrive ici sans rien toucher.
 * AGENT_ONLY_MODULES (get_improvement_plan) n'est pas dans MODULES : exclu.
 *
 * Le module HubSpot reste exposé : ce sont les lectures "à la SalesOS"
 * (pipeline compact, activité fusionnée, owner résolu), plus simples pour le
 * modèle que les objets bruts du connecteur HubSpot officiel.
 */

import type Anthropic from "@anthropic-ai/sdk";
import { MODULES, WRITE_TOOLS } from "@/lib/chat/tools/registry";
import { slackTools } from "@/lib/chat/tools/slack";
import { gmailTools } from "@/lib/chat/tools/gmail";
import { driveTools } from "@/lib/chat/tools/drive";
import { notionTools } from "@/lib/chat/tools/notion";
import { webTools } from "@/lib/chat/tools/web";
import { linkedinTools } from "@/lib/chat/tools/linkedin";
import type { ToolModule } from "@/lib/chat/tools/types";

const MCP_EXCLUDED_MODULES: ReadonlySet<ToolModule> = new Set([
  slackTools,
  gmailTools,
  driveTools,
  // La base de connaissance se lit avec le connecteur Notion officiel, guidé
  // par la carte que sert load_guide("notion_knowledge"). Plan B si un membre
  // n'a pas le connecteur : retirer cette ligne (nos outils sont en lecture seule).
  notionTools,
  webTools,
  linkedinTools,
]);

export const MCP_TOOLS: Anthropic.Tool[] = MODULES.filter((m) => !MCP_EXCLUDED_MODULES.has(m))
  .flatMap((m) => m.defs)
  .filter((t) => !WRITE_TOOLS.has(t.name));

const MCP_TOOL_NAMES: ReadonlySet<string> = new Set(MCP_TOOLS.map((t) => t.name));

/** Garde d'exécution : tools/call ne se fie jamais à tools/list. */
export function isMcpTool(name: string): boolean {
  return MCP_TOOL_NAMES.has(name);
}

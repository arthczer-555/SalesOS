/**
 * Serveur MCP CoachelloHQ, LECTURE SEULE : un `Server` du SDK par requête
 * (Streamable HTTP sans état, réponses JSON). L'auth (jeton -> McpUser) est
 * faite par la route app/api/mcp avant d'arriver ici.
 *
 * `Server` bas niveau plutôt que `McpServer` : il accepte le JSON Schema brut
 * des définitions du registre (McpServer attend du zod).
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool as McpTool } from "@modelcontextprotocol/sdk/types.js";
import { executeTool } from "@/lib/chat/tools/registry";
import type { ChatSource, ToolContext } from "@/lib/chat/tools/types";
import { MCP_TOOLS, isMcpTool } from "./tools";
import { buildMcpInstructions } from "./instructions";
import type { McpUser } from "./tokens";

// Sous la limite sync Netlify (~26s) : on rend la main avec un message clair
// plutôt qu'une 502 muette. L'outil continue en arrière-plan jusqu'au kill.
const TOOL_TIMEOUT_MS = 22_000;
const TIMEOUT = Symbol("timeout");

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | typeof TIMEOUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TIMEOUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMEOUT), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

function renderSources(sources: ChatSource[]): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const s of sources) {
    const key = s.url ?? s.title;
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(s.url ? `- [${s.title}](${s.url})` : `- ${s.title}`);
  }
  return lines.length ? `\n\nSources :\n${lines.join("\n")}` : "";
}

function createMcpServer(user: McpUser, instructions: string | undefined): Server {
  const server = new Server(
    { name: "coachellohq", version: "1.0.0" },
    { capabilities: { tools: {} }, ...(instructions ? { instructions } : {}) },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: MCP_TOOLS.map(
      (t): McpTool => ({
        name: t.name,
        description: t.description,
        inputSchema: t.input_schema as McpTool["inputSchema"],
        annotations: { readOnlyHint: true },
      }),
    ),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const name = req.params.name;
    if (!isMcpTool(name)) {
      return { content: [{ type: "text", text: `Outil inconnu ou non exposé par ce serveur : ${name}` }], isError: true };
    }
    const sources: ChatSource[] = [];
    const ctx: ToolContext = {
      userId: user.id,
      userOwnerId: user.hubspotOwnerId,
      userEmail: user.email,
      surface: "mcp",
      onProgress: () => {},
      onSource: (s) => sources.push(s),
    };
    const started = Date.now();
    try {
      const result = await withTimeout(executeTool(name, req.params.arguments ?? {}, ctx), TOOL_TIMEOUT_MS);
      if (result === TIMEOUT) {
        console.warn(`[mcp] timeout user=${user.id} tool=${name}`);
        return {
          content: [{ type: "text", text: `Délai dépassé (${TOOL_TIMEOUT_MS / 1000} s) pour ${name} : réduis la période ou cible un client ou un deal précis.` }],
          isError: true,
        };
      }
      return { content: [{ type: "text", text: result + renderSources(sources) }] };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      console.error(`[mcp] tool error user=${user.id} tool=${name}:`, e);
      return { content: [{ type: "text", text: `Erreur de l'outil ${name} : ${message}` }], isError: true };
    } finally {
      console.log(`[mcp] user=${user.id} tool=${name} ms=${Date.now() - started}`);
    }
  });

  return server;
}

/** Traite une requête MCP déjà authentifiée (`body` = corps JSON parsé). */
export async function handleMcpRequest(req: Request, user: McpUser, body: unknown): Promise<Response> {
  // Les instructions (équipe HubSpot, catalogue des guides) ne servent qu'au
  // handshake : on ne les calcule pas pour chaque tools/call.
  const messages = Array.isArray(body) ? body : [body];
  const isInitialize = messages.some(
    (m) => typeof m === "object" && m !== null && (m as { method?: unknown }).method === "initialize",
  );
  const instructions = isInitialize ? await buildMcpInstructions(user) : undefined;

  const server = createMcpServer(user, instructions);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  try {
    await server.connect(transport);
    return await transport.handleRequest(req, { parsedBody: body });
  } finally {
    await server.close().catch(() => {});
  }
}

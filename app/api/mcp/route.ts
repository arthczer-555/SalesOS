import { NextRequest, NextResponse } from "next/server";
import { handleMcpRequest } from "@/lib/mcp/server";
import { resolveMcpToken } from "@/lib/mcp/tokens";

export const dynamic = "force-dynamic";

/**
 * Serveur MCP CoachelloHQ, LECTURE SEULE (plan :
 * __documentation/mcp-coachellohq-plan.md). Expose les outils de CoachelloAI
 * filtrés par lib/mcp/tools.ts, exécutés avec l'identité du jeton personnel
 * (Authorization: Bearer chq_..., créé dans /settings) : mêmes droits que dans
 * CoachelloAI (règle viewer appliquée dans les outils).
 *
 * Streamable HTTP SANS ÉTAT, réponses JSON (lib/mcp/server.ts) : pas de
 * session ni de flux SSE (une fonction sync Netlify meurt à ~26s). Route
 * publique dans middleware.ts : l'auth est faite ici.
 */

function httpError(status: number, message: string, code = -32001): NextResponse {
  return NextResponse.json(
    { jsonrpc: "2.0", error: { code, message }, id: null },
    { status, headers: status === 401 ? { "WWW-Authenticate": 'Bearer realm="coachellohq"' } : undefined },
  );
}

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return httpError(401, "Missing token. Create one in CoachelloHQ > Settings > Claude (MCP).");

  const resolved = await resolveMcpToken(token);
  if (resolved && "error" in resolved) return httpError(503, resolved.error);
  if (!resolved) return httpError(401, "Invalid, expired or revoked token. Create a new one in CoachelloHQ > Settings.");

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return httpError(400, "Parse error: invalid JSON body.", -32700);
  }

  return handleMcpRequest(req, resolved, body);
}

// Sans état : pas de flux SSE (GET) ni de session à fermer (DELETE).
export async function GET() {
  return new NextResponse(null, { status: 405, headers: { Allow: "POST" } });
}

export async function DELETE() {
  return new NextResponse(null, { status: 405, headers: { Allow: "POST" } });
}

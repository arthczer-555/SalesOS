import { NextRequest, NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth";
import { createMcpToken, listMcpTokens, revokeMcpToken } from "@/lib/mcp/tokens";

export const dynamic = "force-dynamic";

// Jetons personnels du serveur MCP (/api/mcp). Chacun ne gère que les siens.

export async function GET() {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  const res = await listMcpTokens(user.id);
  if ("error" in res) return NextResponse.json({ tokens: [], error: res.error }, { status: 500 });
  return NextResponse.json({ tokens: res.tokens });
}

export async function POST(req: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { label?: unknown };
  const label = typeof body.label === "string" && body.label.trim() ? body.label.trim().slice(0, 60) : "Claude";
  const res = await createMcpToken(user.id, label);
  if ("error" in res) return NextResponse.json({ error: res.error }, { status: 400 });
  return NextResponse.json({ token: res.token, row: res.row });
}

export async function DELETE(req: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  const id = req.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ error: "Missing id" }, { status: 400 });
  const res = await revokeMcpToken(user.id, id);
  if ("error" in res) return NextResponse.json({ error: res.error }, { status: 400 });
  return NextResponse.json({ ok: true });
}

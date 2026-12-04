/**
 * Jetons personnels du serveur MCP (table mcp_tokens, migration
 * supabase/migrations/mcp_tokens.sql). Le jeton en clair n'existe qu'au moment
 * de sa création : on ne stocke que son hash sha256.
 */

import { createHash, randomBytes } from "node:crypto";
import { db } from "@/lib/db";

export const MCP_TOKEN_PREFIX = "chq_";
const TOKEN_TTL_DAYS = 90;
const MAX_ACTIVE_TOKENS = 5;
// last_used_at n'est réécrit qu'au-delà de ce délai : pas une écriture par appel.
const LAST_USED_REFRESH_MS = 60 * 60 * 1000;

export const MCP_TABLE_MISSING =
  "The mcp_tokens table is missing: apply supabase/migrations/mcp_tokens.sql in Supabase.";

export type McpTokenRow = {
  id: string;
  label: string;
  created_at: string;
  last_used_at: string | null;
  expires_at: string;
  revoked_at: string | null;
};

/** Utilisateur résolu depuis un jeton : de quoi construire le ToolContext. */
export type McpUser = {
  id: string;
  email: string | null;
  name: string | null;
  isAdmin: boolean;
  hubspotOwnerId: string | null;
};

type DbError = { message: string; code?: string } | null;

function isMissingTable(error: DbError): boolean {
  return !!error && (error.code === "42P01" || error.code === "PGRST205" || /mcp_tokens/.test(error.message));
}

function dbError(error: NonNullable<DbError>): string {
  return isMissingTable(error) ? MCP_TABLE_MISSING : error.message;
}

export function hashMcpToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

const ROW_COLUMNS = "id, label, created_at, last_used_at, expires_at, revoked_at";

export async function listMcpTokens(userId: string): Promise<{ tokens: McpTokenRow[] } | { error: string }> {
  const { data, error } = await db
    .from("mcp_tokens")
    .select(ROW_COLUMNS)
    .eq("user_id", userId)
    .order("created_at", { ascending: false });
  if (error) return { error: dbError(error) };
  return { tokens: (data ?? []) as McpTokenRow[] };
}

export async function createMcpToken(
  userId: string,
  label: string,
): Promise<{ token: string; row: McpTokenRow } | { error: string }> {
  const nowIso = new Date().toISOString();
  const { count, error: countError } = await db
    .from("mcp_tokens")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .is("revoked_at", null)
    .gt("expires_at", nowIso);
  if (countError) return { error: dbError(countError) };
  if ((count ?? 0) >= MAX_ACTIVE_TOKENS) {
    return { error: `You already have ${MAX_ACTIVE_TOKENS} active tokens. Revoke one before creating a new one.` };
  }

  const token = MCP_TOKEN_PREFIX + randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await db
    .from("mcp_tokens")
    .insert({ user_id: userId, token_hash: hashMcpToken(token), label, expires_at: expiresAt })
    .select(ROW_COLUMNS)
    .single();
  if (error || !data) return { error: error ? dbError(error) : "Token creation failed." };
  return { token, row: data as McpTokenRow };
}

export async function revokeMcpToken(userId: string, id: string): Promise<{ ok: true } | { error: string }> {
  const { data, error } = await db
    .from("mcp_tokens")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", id)
    .eq("user_id", userId)
    .is("revoked_at", null)
    .select("id");
  if (error) return { error: dbError(error) };
  if (!data || data.length === 0) return { error: "Token not found or already revoked." };
  return { ok: true };
}

/**
 * Jeton -> utilisateur. `null` = jeton inconnu, révoqué ou expiré.
 * `{ error }` = la base ne répond pas comme prévu (table absente, panne) : à
 * distinguer d'un mauvais jeton pour ne pas masquer une migration oubliée.
 */
export async function resolveMcpToken(token: string): Promise<McpUser | null | { error: string }> {
  if (!token.startsWith(MCP_TOKEN_PREFIX)) return null;
  const { data, error } = await db
    .from("mcp_tokens")
    .select("id, user_id, expires_at, revoked_at, last_used_at")
    .eq("token_hash", hashMcpToken(token))
    .maybeSingle();
  if (error) return { error: dbError(error) };
  if (!data || data.revoked_at || new Date(data.expires_at as string).getTime() <= Date.now()) return null;

  const { data: user, error: userError } = await db
    .from("users")
    .select("id, email, name, is_admin, hubspot_owner_id")
    .eq("id", data.user_id)
    .maybeSingle();
  if (userError) return { error: userError.message };
  if (!user) return null;

  const lastUsed = data.last_used_at ? new Date(data.last_used_at as string).getTime() : 0;
  if (Date.now() - lastUsed > LAST_USED_REFRESH_MS) {
    const { error: touchError } = await db
      .from("mcp_tokens")
      .update({ last_used_at: new Date().toISOString() })
      .eq("id", data.id);
    if (touchError) console.error("[mcp] last_used_at update failed:", touchError.message);
  }

  return {
    id: user.id as string,
    email: (user.email as string | null) ?? null,
    name: (user.name as string | null) ?? null,
    isAdmin: !!user.is_admin,
    hubspotOwnerId: (user.hubspot_owner_id as string | null) ?? null,
  };
}

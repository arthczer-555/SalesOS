-- Serveur MCP CoachelloHQ (app/api/mcp, lecture seule) : jetons personnels.
-- Un jeton = l'identité de son utilisateur (mêmes droits que dans CoachelloAI).
-- Seul le hash sha256 est stocké : le jeton en clair n'est montré qu'une fois,
-- à la création dans /settings. Code : lib/mcp/tokens.ts.

CREATE TABLE IF NOT EXISTS mcp_tokens (
  id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   TEXT        NOT NULL UNIQUE,
  label        TEXT        NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ,
  expires_at   TIMESTAMPTZ NOT NULL,
  revoked_at   TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS mcp_tokens_user_idx ON mcp_tokens (user_id, created_at DESC);

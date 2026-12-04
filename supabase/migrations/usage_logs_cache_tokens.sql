-- Tokens de cache Anthropic loggés à part dans usage_logs (2026-12-04).
--
-- Avant : le chat, les agents et le prospecting repliaient le cache dans
-- input_tokens en "équivalent-coût" (lecture x0,1), le scoring des deals
-- l'ignorait. Or le prix d'une lecture cache dépend du modèle (0,1x sur
-- Haiku 4.5, 0,05x sur Sonnet 5.5) : colonnes séparées, prix appliqué par
-- lib/usage/pricing.ts.
--
-- Sans cette migration, logUsage replie le cache dans input_tokens (aucune
-- ligne perdue) et les lectures tolèrent l'absence des colonnes.

ALTER TABLE usage_logs
  ADD COLUMN IF NOT EXISTS cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cache_write_tokens INTEGER NOT NULL DEFAULT 0;

-- Le bilan mensuel, /admin/logs et get_ai_usage lisent par fenêtre de dates.
CREATE INDEX IF NOT EXISTS usage_logs_created_at_idx ON usage_logs (created_at);

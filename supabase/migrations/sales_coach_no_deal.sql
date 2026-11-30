-- Sales Coach, 30/11/2026. Idempotente.
--
-- 1. no_deal_check : décision sur un meeting Claap externe sans carte HubSpot
--    (lib/sales-coach/no-deal.ts). Tant que la colonne manque, aucune alerte
--    "pas de carte" ne part (échec fermé).
--    { status: pending | processing | linked | silent | alerted | error,
--      due_at, attempts, lease_until, decided_at, reason, verdict, certain,
--      company, reasoning, recipients, test, last_recheck_at, linked_deal_id,
--      linked_method, linked_after_alert }
--
-- 2. deal_score_change : ce que le meeting a changé au score du deal
--    (lib/sales-coach/run-analysis.ts, vue "Meetings on this account").
--    { before, after, model_before, model, band_before, band, pending, scored_at }
--
-- 3. Index pour la vue par compte et le filtre Company du Sales Coach.

ALTER TABLE sales_coach_analyses
  ADD COLUMN IF NOT EXISTS no_deal_check     JSONB,
  ADD COLUMN IF NOT EXISTS deal_score_change JSONB;

CREATE INDEX IF NOT EXISTS idx_sales_coach_no_deal_status
  ON sales_coach_analyses ((no_deal_check->>'status'))
  WHERE no_deal_check IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sales_coach_company
  ON sales_coach_analyses (hubspot_company_id);

CREATE INDEX IF NOT EXISTS idx_sales_coach_deal
  ON sales_coach_analyses (hubspot_deal_id);

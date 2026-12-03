-- Après chaque call : champs du deal et note dans HubSpot, 03/12/2026. Idempotente.
--
-- 1. call_facts : ce que l'interlocuteur a dit pendant le call, vérifié en code
--    (lib/sales-coach/call-facts.ts). Sans cette colonne, rien n'est publié.
--    { model, extracted_at, lang, facts: [{ field, value, quote, speaker }],
--      rejected: [{ field, value, quote, reason }], next_step, changes, error }
--
-- 2. hubspot_publish : ce qui a été écrit sur la carte
--    (lib/sales-coach/call-publish.ts).
--    { at, deal_id, audience, note_id, note, fields, kept, fields_refused }

ALTER TABLE sales_coach_analyses
  ADD COLUMN IF NOT EXISTS call_facts      JSONB,
  ADD COLUMN IF NOT EXISTS hubspot_publish JSONB;

CREATE INDEX IF NOT EXISTS idx_sales_coach_publish_deal
  ON sales_coach_analyses ((hubspot_publish->>'deal_id'))
  WHERE hubspot_publish IS NOT NULL;

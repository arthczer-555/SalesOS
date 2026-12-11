-- Cartes créées à la main dans HubSpot (bonne pratique du 2026-11-30) : le
-- webhook deal.creation de l'app privée HubSpot ajoute une ligne par deal ;
-- le traitement de fond (netlify/functions/deal-created-background) la poste
-- dans #1y-new-meetings, ou dans le DM d'Arthur en mode test. Idempotente.
-- À appliquer avant de passer le réglage deal_created_post à test.

CREATE TABLE IF NOT EXISTS hubspot_deal_posts (
  deal_id TEXT PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  event_occurred_at TIMESTAMPTZ,                  -- occurredAt de l'événement HubSpot
  status TEXT NOT NULL DEFAULT 'pending',         -- pending | processing | posted | skipped | failed
  skip_reason TEXT,                               -- deleted | not_prospection | not_r1_scheduled | created_by_coachellohq | not_created_by_a_person | bulk | setting_off
  attempts INT NOT NULL DEFAULT 0,
  lease_until TIMESTAMPTZ,
  mode TEXT,                                      -- test | on : réglage deal_created_post au moment du post
  is_test BOOLEAN NOT NULL DEFAULT false,         -- carte TEST... ou DEMO... (toujours dans le DM d'Arthur)
  posted_channel TEXT,
  posted_ts TEXT,
  deal_name TEXT,
  pipeline TEXT,
  stage TEXT,
  created_by_user_id TEXT,                        -- hs_created_by_user_id (user HubSpot, pas un owner)
  created_by_owner_id TEXT,
  created_by_name TEXT,
  owner_id TEXT,
  booked_by TEXT,
  contact_ids TEXT[] NOT NULL DEFAULT '{}',
  contact_emails TEXT[] NOT NULL DEFAULT '{}',
  company_id TEXT,
  r1_date TIMESTAMPTZ,
  origin TEXT,
  sale_type TEXT,
  missing TEXT[] NOT NULL DEFAULT '{}',           -- champs vides signalés dans le message
  announcement_id UUID,                           -- annonce #1y fermée par cette carte
  lead_id UUID,                                   -- lead inbound relié à la carte
  task_completed BOOLEAN NOT NULL DEFAULT false,  -- tâche d'appel du lead close
  error TEXT
);

CREATE INDEX IF NOT EXISTS idx_hubspot_deal_posts_status ON hubspot_deal_posts (status, created_at);
CREATE INDEX IF NOT EXISTS idx_hubspot_deal_posts_emails ON hubspot_deal_posts USING GIN (contact_emails);

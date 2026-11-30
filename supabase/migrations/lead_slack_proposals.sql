-- Validation des leads dans le fil Slack (décision du 2026-11-30) : pour chaque
-- vraie demande postée dans #1a-new-incoming-leads, le bot répond dans le fil
-- (contact, société, Source, offre) en taguant Quentin, qui valide en taguant
-- l'owner : contact + tâche d'appel HubSpot assignés à cet owner
-- (lib/leads/slack-flow). À appliquer AVANT d'allumer le réglage
-- lead_slack_validation. Idempotente.

CREATE TABLE IF NOT EXISTS lead_slack_proposals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Le post du lead dans #1a (la ligne leads est rattachée par le traitement de fond)
  slack_channel_id TEXT NOT NULL,
  slack_ts TEXT NOT NULL,
  lead_id UUID REFERENCES leads(id) ON DELETE CASCADE,
  source_kind TEXT NOT NULL DEFAULT 'channel',      -- channel (fil du lead) | mirror (copie dans le DM de test)
  mode TEXT NOT NULL DEFAULT 'test',                -- test | live
  status TEXT NOT NULL DEFAULT 'received',          -- received | analyzing | skipped | proposed | awaiting_info | creating | validated | rejected | failed
  skip_reason TEXT,                                 -- email_gate | not_a_lead | already_handled
  -- Où vit la conversation : le fil du lead, ou le DM de test
  thread_channel TEXT NOT NULL,
  thread_ts TEXT NOT NULL,
  bot_message_ts TEXT,
  lease_until TIMESTAMPTZ,
  attempts INT NOT NULL DEFAULT 0,
  proposal JSONB,                                   -- proposition affichée (champs, manques, infos HubSpot)
  overrides JSONB NOT NULL DEFAULT '{}'::jsonb,     -- corrections du fil (priment sur l'analyse)
  thread_log JSONB NOT NULL DEFAULT '[]'::jsonb,    -- messages du fil traités, et ce qui en a été fait
  pending_owner_user_id UUID,                       -- owner tagué alors qu'il manquait une info
  owner_user_id UUID,
  hubspot_task_id TEXT,
  hubspot_contact_id TEXT,
  reminder_sent_at TIMESTAMPTZ,
  decided_by_slack_id TEXT,
  decided_at TIMESTAMPTZ,
  error TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_lead_slack_proposals_message ON lead_slack_proposals (slack_channel_id, slack_ts);
CREATE UNIQUE INDEX IF NOT EXISTS uq_lead_slack_proposals_lead ON lead_slack_proposals (lead_id) WHERE lead_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_lead_slack_proposals_bot_msg ON lead_slack_proposals (thread_channel, bot_message_ts) WHERE bot_message_ts IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_lead_slack_proposals_thread ON lead_slack_proposals (thread_channel, thread_ts);
CREATE INDEX IF NOT EXISTS idx_lead_slack_proposals_status ON lead_slack_proposals (status, created_at);

-- File des événements Slack d'une proposition (réaction, message du fil),
-- traités dans l'ordre des ts Slack. Clé : msg:<canal>:<ts> pour un message
-- (la même que la lecture de secours du fil par la maintenance), event_id
-- Slack pour une réaction. Un rejeu n'ajoute rien.
CREATE TABLE IF NOT EXISTS lead_slack_events (
  event_key TEXT PRIMARY KEY,
  proposal_id UUID NOT NULL REFERENCES lead_slack_proposals(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  kind TEXT NOT NULL,                               -- reaction | thread_message
  slack_ts TEXT,
  slack_user_id TEXT,
  payload JSONB,
  processed_at TIMESTAMPTZ,
  result TEXT
);

CREATE INDEX IF NOT EXISTS idx_lead_slack_events_pending ON lead_slack_events (proposal_id, processed_at, slack_ts);

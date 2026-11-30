-- Rescore d'un deal depuis la fiche (bouton Rescore). Le scoring BANT (contexte
-- HubSpot + Claap + Slack, sortie KUNA jusqu'à 8 000 tokens) dépasse la limite
-- des fonctions synchrones Netlify (~26 s) : la plateforme renvoyait sa page
-- HTML de timeout et la fiche affichait "Unexpected token '<'".
-- POST /api/deals/score crée un job, la Background Function
-- deals-rescore-background le traite (jusqu'à 15 min), la fiche poll
-- GET /api/deals/score?jobId= jusqu'à done / error.
-- Sans cette table, la route retombe sur le chemin synchrone d'avant.
CREATE TABLE IF NOT EXISTS deal_rescore_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_id TEXT NOT NULL,
  user_id TEXT,
  status TEXT NOT NULL DEFAULT 'running',   -- running | done | error
  result JSONB,                              -- même forme que l'ancienne réponse de POST /api/deals/score
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS deal_rescore_jobs_deal_idx ON deal_rescore_jobs (deal_id, created_at DESC);

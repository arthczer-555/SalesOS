// Cartes créées à la main dans HubSpot (webhook deal.creation, bonne pratique du
// 2026-11-30) : lecture, filtres, message dans #1y-new-meetings, boucle #1y
// fermée. Déclenchée par app/api/webhooks/hubspot-closed-won (qui répond à
// HubSpot en moins de 5 s) et par le balayage de meeting-announcements-scheduled.
import { drainDealPosts } from "../../lib/meetings/new-cards/process";

export const config = { type: "background" };

// Les associations et les champs saisis dans l'interface arrivent juste après
// l'événement : on laisse HubSpot finir avant de lire la carte.
const DEFAULT_WAIT_MS = 25_000;

export default async (req: Request) => {
  const internalSecret = process.env.INTERNAL_SECRET;
  if (!internalSecret || req.headers.get("x-internal-secret") !== internalSecret) {
    console.error("[deal-created-bg] unauthorized");
    return;
  }
  let body: { waitMs?: number } = {};
  try {
    body = (await req.json()) as { waitMs?: number };
  } catch {
    // corps vide : attente par défaut
  }
  const waitMs = Math.min(60_000, Math.max(0, typeof body.waitMs === "number" ? body.waitMs : DEFAULT_WAIT_MS));
  if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
  const siteOrigin = process.env.URL || process.env.SITE_URL || null;
  try {
    for (let round = 0; round < 5; round++) {
      const res = await drainDealPosts({ siteOrigin });
      if (res.claimed) console.log("[deal-created-bg]", JSON.stringify(res));
      // Un échec est retenté par le balayage planifié, pas en boucle ici.
      if (!res.claimed || res.bulk || res.failed) break;
    }
  } catch (e) {
    console.error("[deal-created-bg] failed:", e instanceof Error ? e.message : e);
  }
};

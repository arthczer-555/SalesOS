// Récap du lundi "couverture meetings Claap <-> cartes HubSpot", en DM à
// Arthur (lib/sales-coach/coverage.ts). Déclenchée par meeting-coverage-scheduled.
import { sendCoverageReport } from "../../lib/sales-coach/coverage";

export const config = { type: "background" };

export default async (req: Request) => {
  const internalSecret = process.env.INTERNAL_SECRET;
  if (!internalSecret || req.headers.get("x-internal-secret") !== internalSecret) {
    console.error("[meeting-coverage-bg] unauthorized");
    return;
  }
  try {
    const res = await sendCoverageReport();
    if (res.ok) console.log(`[meeting-coverage-bg] sent (${res.text.length} chars)`);
    else console.error(`[meeting-coverage-bg] not sent: ${res.error}`);
  } catch (e) {
    console.error("[meeting-coverage-bg] failed:", e instanceof Error ? e.message : e);
  }
};

// Aperçu du récap du lundi "couverture meetings Claap <-> cartes HubSpot"
// (lib/sales-coach/coverage.ts), SANS envoi.
//
// Usage :
//   node --env-file=.env.local --no-warnings --import ./scripts/ts-hooks/register.mjs scripts/test-meeting-coverage.mts [--json]

import { buildCoverageReport, formatCoverageSlack } from "@/lib/sales-coach/coverage";

const report = await buildCoverageReport(null);
if (process.argv.includes("--json")) console.log(JSON.stringify(report, null, 2));
else console.log(formatCoverageSlack(report));

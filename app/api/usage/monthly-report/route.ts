import { NextRequest, NextResponse } from "next/server";
import { authenticateCronOrUser } from "@/lib/cron-auth";
import { db } from "@/lib/db";
import { isMonthKey } from "@/lib/usage/report";
import { sendMonthlyUsageReport } from "@/lib/usage/monthly-slack";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Bilan mensuel de la consommation Claude (lib/usage/monthly-slack.ts), en DM
 * Slack à Arthur. Appelé le 1er du mois par
 * netlify/functions/usage-report-scheduled.mts (Bearer CRON_SECRET) ou par un
 * admin depuis /admin/logs.
 *
 * Body : { month?: "YYYY-MM" (défaut : mois précédent, UTC), dryRun?: boolean
 * (renvoie le texte sans l'envoyer) }.
 */
export async function POST(req: NextRequest) {
  const auth = await authenticateCronOrUser(req);
  if (!auth) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  if (!auth.isCron) {
    const { data: userRow } = await db.from("users").select("is_admin").eq("id", auth.userId).single();
    if (!userRow?.is_admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = (await req.json().catch(() => ({}))) as { month?: unknown; dryRun?: unknown };
  if (body.month !== undefined && !isMonthKey(body.month)) {
    return NextResponse.json({ error: "month must be YYYY-MM" }, { status: 400 });
  }

  const result = await sendMonthlyUsageReport({
    month: body.month as string | undefined,
    dryRun: body.dryRun === true,
  });
  return NextResponse.json(result, { status: result.ok ? 200 : 502 });
}

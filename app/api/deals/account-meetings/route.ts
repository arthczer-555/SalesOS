import { NextRequest, NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth";
import { loadAccountMeetings } from "@/lib/deals/account-meetings";

export const dynamic = "force-dynamic";

/**
 * Meetings Claap analysés sur le compte d'un deal (toutes les cartes de sa
 * société). Même accès que /api/deals/details : toute personne connectée.
 * Renvoie toujours la forme complète, avec `error` si la lecture échoue
 * (le fetcher SWR avale les non-2xx).
 */
export async function GET(req: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  const dealId = req.nextUrl.searchParams.get("dealId");
  const companyId = req.nextUrl.searchParams.get("companyId");
  if (!dealId && !companyId) return NextResponse.json({ error: "dealId or companyId required", meetings: [] }, { status: 400 });
  try {
    const result = await loadAccountMeetings({ dealId, companyId });
    return NextResponse.json(result);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[deals/account-meetings]", msg);
    return NextResponse.json({ error: msg, companyIds: [], companyName: null, dealIds: [], meetings: [], coverage: "" }, { status: 500 });
  }
}

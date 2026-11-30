import { NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth";
import { syncLeadsFromSlack } from "@/lib/leads/sync";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Slow-leaking deadline: stop fetching new pages a few seconds before the
// platform timeout so the final DB commit has room to finish.
const DEADLINE_MS = 55_000;

export async function POST() {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const res = await syncLeadsFromSlack({ deadlineMs: DEADLINE_MS });
  if (!res.ok) return NextResponse.json({ error: res.error, inserted: res.inserted }, { status: res.status });
  return NextResponse.json({ inserted: res.inserted, complete: res.complete });
}

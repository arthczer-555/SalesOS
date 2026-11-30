import { NextRequest, NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth";
import { createRescoreJob, failRescoreJob, readRescoreJob, rescoreDeal } from "@/lib/deals/rescore";

export const dynamic = "force-dynamic";
// Inerte sur Netlify (limite synchrone ~26 s) : d'où la fonction de fond en prod.
export const maxDuration = 120;

// process.env.NETLIFY n'est pas posé au runtime du handler Next : URL /
// DEPLOY_URL le sont (même détection que /api/deals/analyze).
function runsInBackground(): boolean {
  const isNetlifyEnv = !!(process.env.NETLIFY || process.env.URL || process.env.DEPLOY_URL);
  return isNetlifyEnv && process.env.NODE_ENV !== "development";
}

async function rescoreInline(dealId: string, userId: string) {
  try {
    return NextResponse.json(await rescoreDeal(dealId, userId));
  } catch (e) {
    console.error("[deals/score] ERROR:", e instanceof Error ? e.stack : e);
    return NextResponse.json({ error: e instanceof Error ? e.message : "Error" }, { status: 500 });
  }
}

/**
 * Lance le Rescore d'un deal. Prod : crée un job traité par la fonction de fond
 * deals-rescore-background et renvoie { status: "running", jobId } (202), la
 * fiche poll GET ?jobId=. Dev : attend le résultat et le renvoie directement.
 */
export async function POST(req: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const { dealId } = (await req.json().catch(() => ({}))) as { dealId?: string };
  if (!dealId) return NextResponse.json({ error: "dealId missing" }, { status: 400 });

  if (!runsInBackground()) return rescoreInline(dealId, user.id);

  let job: { id: string; reused: boolean };
  try {
    job = await createRescoreJob(dealId, user.id);
  } catch (e) {
    // Table deal_rescore_jobs absente (migration non appliquée) : chemin
    // synchrone d'avant, qui passe tant que le scoring tient sous ~26 s.
    console.error("[deals/score] job not created, inline fallback:", e instanceof Error ? e.message : e);
    return rescoreInline(dealId, user.id);
  }

  if (!job.reused) {
    const internalSecret = process.env.INTERNAL_SECRET;
    const fail = async (message: string) => {
      console.error(`[deals/score/${dealId}] ${message}`);
      await failRescoreJob(job.id, message);
      return NextResponse.json({ error: message }, { status: 500 });
    };
    if (!internalSecret) return fail("INTERNAL_SECRET not configured");
    try {
      const bgRes = await fetch(`${req.nextUrl.origin}/.netlify/functions/deals-rescore-background`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-internal-secret": internalSecret },
        body: JSON.stringify({ jobId: job.id }),
        signal: AbortSignal.timeout(8000),
      });
      if (bgRes.status !== 202 && !bgRes.ok) {
        const text = await bgRes.text().catch(() => "");
        return fail(`Background function returned ${bgRes.status}: ${text.slice(0, 200)}`);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // Timeout du déclenchement : la fonction de fond a pu démarrer, le polling tranchera.
      if (!msg.includes("aborted") && !msg.includes("timeout")) return fail(`Background trigger failed: ${msg}`);
    }
  }

  return NextResponse.json({ status: "running", jobId: job.id }, { status: 202 });
}

/** État d'un job de Rescore : { status: running | done | error, result, error }. */
export async function GET(req: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const jobId = req.nextUrl.searchParams.get("jobId");
  if (!jobId) return NextResponse.json({ error: "jobId missing" }, { status: 400 });

  try {
    const job = await readRescoreJob(jobId);
    if (!job) return NextResponse.json({ status: "error", result: null, error: "Rescore job not found" }, { status: 404 });
    return NextResponse.json({ status: job.status, result: job.result, error: job.error });
  } catch (e) {
    return NextResponse.json({ status: "error", result: null, error: e instanceof Error ? e.message : "Error" }, { status: 500 });
  }
}

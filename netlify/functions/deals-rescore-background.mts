import { runRescoreJob } from "../../lib/deals/rescore";

/**
 * Rescore d'un deal depuis la fiche (lib/deals/rescore.ts) : le scoring dépasse
 * les ~26 s d'une fonction synchrone. Déclenchée par POST /api/deals/score avec
 * l'id du job ; le résultat ou l'erreur est écrit dans deal_rescore_jobs.
 */
export default async (req: Request) => {
  const internalSecret = process.env.INTERNAL_SECRET;
  if (!internalSecret || req.headers.get("x-internal-secret") !== internalSecret) {
    console.error("[deals-rescore-bg] unauthorized");
    return;
  }

  let jobId: string | undefined;
  try {
    jobId = ((await req.json()) as { jobId?: string }).jobId;
  } catch {
    console.error("[deals-rescore-bg] invalid JSON body");
    return;
  }
  if (!jobId) {
    console.error("[deals-rescore-bg] missing jobId");
    return;
  }

  await runRescoreJob(jobId);
  console.log(`[deals-rescore-bg] job ${jobId} processed`);
};

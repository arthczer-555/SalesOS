/**
 * Banc de la pipeline review (lib/deals/pipeline-review-send.ts), avec les vrais
 * deals et les vrais scores.
 *
 * Usage :
 *   node --env-file=.env.local --no-warnings --import ./scripts/ts-hooks/register.mjs scripts/test-pipeline-review.mts [options]
 *
 *   (rien)            affiche les messages, n'envoie rien (appelle l'IA)
 *   --no-ai           affiche les messages avec les phrases de secours, sans IA
 *   --owner Baptiste  un seul commercial
 *   --check           vérifie les jours d'envoi et le choix des deals (sans réseau)
 *   --send            envoie les messages à Arthur en mode test (jamais aux AE) ;
 *                     la réservation de test du jour est effacée avant, pour pouvoir relancer
 */
import assert from "node:assert/strict";
import { db } from "@/lib/db";
import { DEFAULT_SCORE_MODEL } from "@/lib/deal-scoring";
import { buildPipelineReview, loadPipelineReviews, previousScoringDate, reviewItemCount, type ReviewDeal } from "@/lib/deals/pipeline-review";
import { cleanAction, dueRunDate, listReviewRecipients, renderReview, reviewDueDay, sendPipelineReviews, writeActions } from "@/lib/deals/pipeline-review-send";
import type { ScoringBatchState } from "@/lib/deals/score-batch";
import type { KunaEntry } from "@/lib/deals/kuna";

const APP_URL = "https://coachello-sales.netlify.app";
const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(`--${n}`);
const opt = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });

function check() {
  // Jours d'envoi
  assert.equal(reviewDueDay(new Date("2026-12-15T22:20:00Z")), "2026-12-16"); // mardi 23h20 Paris
  assert.equal(reviewDueDay(new Date("2026-12-16T00:30:00Z")), "2026-12-16"); // lu après minuit : même matin
  assert.equal(reviewDueDay(new Date("2026-12-16T09:00:00Z")), "2026-12-17"); // lu après 9h : le lendemain
  assert.equal(reviewDueDay(new Date("2027-01-01T22:20:00Z")), "2027-01-04"); // vendredi soir : lundi
  assert.equal(reviewDueDay(new Date("2027-05-15T22:20:00Z")), "2027-05-17"); // samedi : lundi
  const batch = { status: "done", processedAt: "2026-12-15T22:20:00Z", summary: { scored: 10, hubspotWritten: 0, failed: 0, errors: [] } } as unknown as ScoringBatchState;
  assert.equal(dueRunDate(batch, new Date("2026-12-16T08:00:00Z")), "2026-12-15"); // 9h Paris
  assert.equal(dueRunDate(batch, new Date("2026-12-16T07:30:00Z")), null); // 8h30
  assert.equal(dueRunDate(batch, new Date("2026-12-16T10:00:00Z")), null); // 11h
  assert.equal(dueRunDate(batch, new Date("2026-12-17T08:00:00Z")), null); // pas de rattrapage
  assert.equal(dueRunDate({ ...batch, summary: { ...batch.summary!, scored: 0 } }, new Date("2026-12-16T08:00:00Z")), null);
  assert.equal(previousScoringDate("2026-12-15"), "2026-12-01");
  assert.equal(previousScoringDate("2027-01-01"), "2026-12-15");
  assert.equal(previousScoringDate("2027-01-02"), "2026-12-15");

  // Phrases de l'IA
  assert.equal(cleanAction("Ask Renaud if the 2027 budget is still on."), "Ask Renaud if the 2027 budget is still on");
  for (const bad of ["Ask Erica before December 15", "Call Kelly this week", "Debrief with Daisuke after 27/11", "Propose a call on Tuesday", "Close it by May", "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen", 3]) {
    assert.equal(cleanAction(bad), null, String(bad));
  }
  assert.equal(cleanAction("Ask Marie if they may test it"), "Ask Marie if they may test it");

  // Choix des deals
  const kuna = (known: string[]): KunaEntry[] => ["budget", "decision_date", "economic_buyer", "champion", "approval_process", "urgency", "target_population", "org_context"]
    .map((key) => ({ key, status: known.includes(key) ? "K" : "U", evidence: "", source: null, action: "" }) as KunaEntry);
  const deal = (id: string, o: Partial<ReviewDeal>): ReviewDeal => ({
    id, name: id, ownerId: "1", pipeline: "prospection", role: "opportunity", stageLabel: "", amount: null, score: 35, band: "low", columnBand: "low",
    kuna: kuna(["economic_buyer", "urgency", "target_population", "org_context"]), nextMove: null, daysSilent: 2, hasPlannedActivity: false, notMovedByScore: false, ...o,
  });
  const r = buildPipelineReview("1", [
    deal("near", {}),
    deal("near-quiet", { daysSilent: 40 }),
    deal("near-rfp", { notMovedByScore: true }),
    deal("quiet-planned", { daysSilent: 40, hasPlannedActivity: true, score: 10, kuna: kuna(["champion"]) }),
    deal("r1", { role: "r1_scheduled", daysSilent: 90, score: null, kuna: null, columnBand: null }),
    deal("weak-sales", { pipeline: "sales", role: "proposal", score: 35, amount: 1000, columnBand: null }),
    deal("solid-sales", { pipeline: "sales", role: "qualified", score: 82, band: "qualified", columnBand: null }),
    deal("old-discovery", { pipeline: "sales", role: "r1_scheduled", columnBand: null }),
    deal("other-owner", { ownerId: "2" }),
  ], { since: "2026-12-01", bands: new Map([["near", "medium"], ["weak-sales", "low"]]) });
  assert.deepEqual(r.close.items.map((i) => i.deal.id), ["near"]);
  assert.equal(r.close.items[0].pointsMissing, 5);
  assert.deepEqual(r.quiet.items.map((i) => i.deal.id), ["near-quiet"]);
  assert.deepEqual(r.fragile.items.map((i) => i.deal.id), ["weak-sales"]);
  assert.deepEqual(r.fragile.items[0].missing, ["budget", "decision date"]);
  assert.deepEqual([r.prospection.total, r.prospection.r1, r.prospection.low, r.sales.total, r.sales.withoutAmount], [6, 2, 4, 2, 1]);
  assert.deepEqual(r.changes, { since: "2026-12-01", up: 0, down: 1 });
  console.log("check OK");
}

if (flag("check")) {
  check();
} else if (flag("send")) {
  const { error } = await db.from("deal_ae_digest_log").delete().like("owner_id", "test:%").eq("run_date", today);
  if (error) throw new Error(error.message);
  console.log(JSON.stringify(await sendPipelineReviews({ mode: "test", runDate: today, appUrl: APP_URL }), null, 1));
} else {
  const who = opt("owner")?.toLowerCase();
  const recipients = (await listReviewRecipients()).filter((r) => !who || r.name.toLowerCase().includes(who));
  const reviews = await loadPipelineReviews({ ownerIds: recipients.map((r) => r.ownerId), runDate: today });
  for (const to of recipients) {
    const review = reviews.get(to.ownerId)!;
    console.log(`\n================ ${to.name} (${reviewItemCount(review)} deals)`);
    const actions = flag("no-ai") ? new Map<string, string>() : await writeActions(review, DEFAULT_SCORE_MODEL);
    console.log(renderReview({ review, actions, now: new Date(), appUrl: APP_URL }).replace(/<https:[^|>]*\|([^>]*)>/g, "$1"));
  }
}

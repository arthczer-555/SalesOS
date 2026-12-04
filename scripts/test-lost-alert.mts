/**
 * Banc de l'alerte #15-closed-lost (lib/deals/lost-alert.ts). N'envoie rien.
 *
 * Usage :
 *   node --env-file=.env.local --no-warnings --import ./scripts/ts-hooks/register.mjs scripts/test-lost-alert.mts [--check] [--days N]
 *
 *   --check   règles (sans réseau)
 *   --analyzed  avec --days : seulement les deals qui ont déjà une analyse IA
 *   --days N  affiche les messages des N derniers jours (défaut 7), tels qu'ils partiraient
 */
import assert from "node:assert/strict";
import { aiLine, BULK_MAX, lossKey, planLostAlerts, readLossAnalyses, readLostDeals, readOwnerNames, renderLostBulk, renderLostDeal, type LostDeal } from "@/lib/deals/lost-alert";
import { hasRejectedQuote, proveInExchanges, sanitizeLossSummary } from "@/lib/deals/loss-analysis";

const argv = process.argv.slice(2);
const days = Number(argv[argv.indexOf("--days") + 1]) || 7;

if (argv.includes("--check")) {
  const now = new Date("2026-12-04T10:00:00Z");
  const since = new Date("2026-12-04T08:00:00Z");
  const deal = (id: string, o: Partial<LostDeal> = {}): LostDeal => ({
    id, name: id, ownerId: "1", pipeline: "Sales", lostAt: "2026-12-04T09:00:00.000Z", amount: null, category: "Timing", categoryLabel: "Timing", detail: null, reactivable: null, reactivationDate: null, fromNurture: false, ...o,
  });
  const done = deal("done");
  const plan = planLostAlerts(
    [
      deal("ok"),
      deal("first", { lostAt: "2026-12-04T08:30:00.000Z" }),
      deal("before", { lostAt: "2026-12-04T07:59:00.000Z" }),
      deal("duplicate", { category: "Duplicate or error" }),
      deal("nurture", { fromNurture: true }),
      deal("too-recent", { lostAt: "2026-12-04T09:57:00.000Z" }),
      deal("no-reason-yet", { category: null, categoryLabel: null, lostAt: "2026-12-04T09:30:00.000Z" }),
      deal("no-reason", { category: null, categoryLabel: null, lostAt: "2026-12-04T08:50:00.000Z" }),
      deal("TEST - x"),
      deal("TEST3 y"),
      deal("DEMO", { name: "DEMO - x" }),
      done,
    ],
    { since, now, handled: { [lossKey(done)]: now.toISOString() } },
  );
  assert.deepEqual(plan.post.map((d) => d.id), ["first", "no-reason", "ok"]);
  assert.deepEqual(plan.skip.map((d) => d.id).sort(), ["before", "duplicate", "nurture"]);
  assert.deepEqual(plan.wait.map((d) => d.id).sort(), ["no-reason-yet", "too-recent"]);
  assert.deepEqual(plan.testCards.map((d) => d.id).sort(), ["DEMO", "TEST - x", "TEST3 y"]);
  const t = renderLostDeal(deal("x", { detail: "a <b> & c", reactivable: true }), "Mehdi");
  assert.match(t, /\*Details:\* a &lt;b&gt; &amp; c/);
  assert.match(t, /\*Reactivation date:\* not filled in/);
  assert.doesNotMatch(renderLostDeal(deal("x", { reactivable: false }), "Mehdi"), /Reactivation date/);
  const ex = "[2026-10-14 EMAIL REÇU de Nicolas] Votre proposition n’est pas différenciante face à « Client Virtuel ». Reparlons-en en février.";
  const sum = (o: Record<string, unknown>) => sanitizeLossSummary({ why: "They kept their in-house tool", why_quote: "n'est pas différenciante face à \"Client Virtuel\"", reactivable: "yes", reactivable_quote: "Reparlons-en en février", how: "call Nicolas in February", ...o }, ex, "2026-10-14");
  const line = (o: Record<string, unknown>) => aiLine({ status: "ready", summary: sum(o) });
  assert.equal(line({}), '*CoachelloAI:* "They kept their in-house tool. Reactivable: yes, call Nicolas in February."');
  // Extrait inventé : l'affirmation disparaît.
  assert.equal(line({ why_quote: "nous n'avons plus de budget" }), '*CoachelloAI:* "Reason not proven by our exchanges. Last sign from the prospect: 14 Oct 2026. Reactivable: yes, call Nicolas in February."');
  assert.equal(line({ reactivable_quote: "on en reparle l'an prochain" }), '*CoachelloAI:* "They kept their in-house tool."');
  assert.equal(line({ why: "", why_quote: "", reactivable: "unclear", reactivable_quote: "" }), '*CoachelloAI:* "Reason not proven by our exchanges. Last sign from the prospect: 14 Oct 2026."');
  // Mise en forme d'email et extrait coupé : acceptés si chaque morceau est dans le texte.
  assert.ok(proveInExchanges("continuer à vous différencier par la valeur humaine", "continuer à vous différencier par la*\r\nvaleur humaine*, et ce"));
  assert.ok(proveInExchanges("n'est pas différenciante [...] reparlons-en en février", ex));
  assert.equal(proveInExchanges("n'est pas différenciante ... budget coupé pour 2027", ex), null);
  assert.equal(hasRejectedQuote({ why_quote: "phrase jamais écrite", reactivable_quote: "" }, ex), true);
  assert.equal(hasRejectedQuote({ why_quote: "", reactivable_quote: "" }, ex), false);
  assert.ok(sum({ why: "w ".repeat(60) }).why!.split(" ").length <= 22);
  assert.equal(line({ why: 'They kept "Client Virtuel"' }), `*CoachelloAI:* "They kept 'Client Virtuel'. Reactivable: yes, call Nicolas in February."`);
  assert.equal(aiLine({ status: "none" }), null);
  assert.equal(renderLostDeal(deal("x"), "Mehdi", null, { status: "ready", summary: sum({}) }).split("\n").filter((l) => l.includes("CoachelloAI")).length, 1);
  console.log("check OK");
} else {
  const since = new Date(Date.now() - days * 864e5);
  const [deals, owners] = await Promise.all([readLostDeals({ since }), readOwnerNames()]);
  const plan = planLostAlerts(deals, { since, handled: {}, now: new Date() });
  console.log(`${deals.length} lost, ${plan.post.length} to post, ${plan.testCards.length} test cards, ${plan.skip.length} skipped, ${plan.wait.length} waiting\n`);
  const show = (s: string) => console.log(s.replace(/<https:[^|>]*\|([^>]*)>/g, "$1") + "\n");
  const analyses = await readLossAnalyses(plan.post);
  const list = argv.includes("--analyzed") ? plan.post.filter((d) => analyses.get(d.id)?.status === "ready") : plan.post;
  for (const d of list.slice(-BULK_MAX)) show(renderLostDeal(d, d.ownerId ? owners.get(d.ownerId) ?? null : null, null, analyses.get(d.id)));
  if (plan.post.length > BULK_MAX) { console.log("--- more than", BULK_MAX, ": one grouped message instead\n"); show(renderLostBulk(plan.post, owners)); }
}

/**
 * Banc d'essai "champs et note HubSpot après un call" (lib/sales-coach/call-publish.ts).
 *
 * Usage :
 *   node --env-file=.env.local --no-warnings --import ./scripts/ts-hooks/register.mjs scripts/test-call-publish.mts <commande>
 *
 * Sans rien écrire sur les deals (dry : seul le coût IA est noté dans les logs d'usage) :
 *   check                       contrôles hors ligne (phrases, nombres, saisies humaines, notes ignorées)
 *   dry [--limit 20] [--id ID] [--json FICHIER]
 *                               relit les derniers calls avec l'IA et affiche champs et note proposés
 *
 * Écriture sur une carte TEST seulement :
 *   live --deal ID              remplit les champs et poste la note, met la note à jour, puis retire tout
 */
import { writeFileSync } from "node:fs";
import { db } from "@/lib/db";
import { hubspotFetch } from "@/lib/hubspot";
import { decideField, isBlankField, timelineBucket, type OwnFieldWrite } from "@/lib/hubspot/call-fields";
import { previewCallFields, readGuardDeal, revertCallFields, writeCallFields } from "@/lib/hubspot/deal-writes";
import { archiveCallNote, upsertCallNote } from "@/lib/hubspot/note-writes";
import { isClosedStage, isSalesMotionPipeline, isTestDealName } from "@/lib/hubspot/pipeline-model";
import { isSalesOsNote } from "@/lib/hubspot/salesos-notes";
import { fetchDealExchanges, fetchEngagementPreviews } from "@/lib/deals/context-sources";
import { extractCallFacts, loadSpeakerContext, type CallFacts } from "@/lib/sales-coach/call-facts";
import { checkFacts, checkNextStep, checkQuote, dateInQuote, externalSpoke, numbersIn, parseTurns, speakerSide, type SpeakerContext } from "@/lib/sales-coach/call-facts-check";
import { bestNameMatch, companyTokens, domainLabel, nameMatchStrength } from "@/lib/sales-coach/company-match";
import { clientSections, prospectSections, renderNoteHtml, toProposals } from "@/lib/sales-coach/call-publish";
import { evaluateClientCard, evaluateSureMatch } from "@/lib/sales-coach/deal-match";
import { detectOutputLang } from "@/lib/sales-coach/language";

const argv = process.argv.slice(2);
const command = argv[0] ?? "check";
const opt = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

// ── check ───────────────────────────────────────────────────────────────────

let failures = 0;
function ok(label: string, cond: boolean, detail?: unknown) {
  if (!cond) failures++;
  console.log(`${cond ? "✔" : "✖"} ${label}${cond ? "" : ` -> ${JSON.stringify(detail)}`}`);
}

function cmdCheck() {
  const MEETING = "2026-12-02T10:00:00Z";
  const ctx: SpeakerContext = {
    internalNames: ["Julie Huber", "Quentin Bouche", "Arthur Czernichow"],
    internalEmails: ["julie@coachello.io", "leon@coachello.io"],
    externals: [{ name: "Patrick Khattak", email: "patrick.khattak@rstover.com" }, { name: null, email: "nidhi.grelaud@hbs.tv" }, { name: "Julie Dorin", email: "jdorin@strongtie.com" }],
  };
  const transcript = [
    "00:05 Julie Huber: Hello Patrick, so you have a budget of 50k euros for this, right?",
    "00:12 Khattak, Patrick: Yes, we have a budget of 20k euros,",
    "00:15 Khattak, Patrick: but it is not approved yet by finance.",
    "00:30 Speaker 2: We will decide in January next year for sure.",
    "00:40 Nidhi Grelaud: We want to train 120 managers on feedback.",
    "00:50 Nidhi Grelaud: It could be between 100 and 120 managers in fact.",
    "01:00 Nidhi Grelaud: We have a budget of 150 euros per person for this.",
    "01:10 Nidhi Grelaud: The decision will be made on 15 January by our HR director.",
    "01:20 Leon Wever: I will send you the demo access before 15 December.",
    "01:30 Julie Dorin: We use Workday and Microsoft Teams everywhere.",
    "01:40 Nidhi Grelaud: We have 30k dollars for the pilot.",
  ].join("\n");
  const turns = parseTurns(transcript);

  console.log("\nQui parle");
  ok("nom inversé d'un externe reconnu", speakerSide("Khattak, Patrick", ctx) === "external", speakerSide("Khattak, Patrick", ctx));
  ok("externe connu par son email", speakerSide("Nidhi Grelaud", ctx) === "external");
  ok("Coachello par son nom", speakerSide("Julie Huber", ctx) === "internal");
  ok("Coachello par son email seul", speakerSide("Leon Wever", ctx) === "internal");
  ok("même prénom qu'un Coachello, autre nom", speakerSide("Julie Dorin", { ...ctx, externals: [{ name: "Julie Dorin", email: "jdorin@strongtie.com" }] }) === "external");
  ok("prénom seul d'un Coachello", speakerSide("Julie", ctx) !== "external");
  ok("Speaker 2 = inconnu", speakerSide("Speaker 2", ctx) === "unknown");
  ok("salle Coachello = interne", speakerSide("Coachello Meeting Room", ctx) === "internal");

  console.log("\nPhrases");
  ok("phrase exacte sur deux lignes d'une même personne", checkQuote("we have a budget of 20k euros, but it is not approved yet", turns, ctx).ok);
  ok("phrase inventée refusée", checkQuote("our budget is fully approved by the board", turns, ctx).ok === false);
  const coach = checkQuote("so you have a budget of 50k euros for this", turns, ctx);
  ok("phrase d'un Coachello refusée", !coach.ok && coach.reason === "not_the_prospect", coach);
  const unk = checkQuote("We will decide in January next year for sure", turns, ctx);
  ok("locuteur inconnu refusé", !unk.ok && unk.reason === "unknown_speaker", unk);
  ok("phrase trop courte refusée", checkQuote("Yes", turns, ctx).ok === false);

  console.log("\nNombres");
  for (const [s, n] of [["20k euros", 20000], ["20 000 €", 20000], ["20,000 dollars", 20000], ["20.000 euros", 20000], ["1.5 million", 1500000], ["on a 35 K€", 35000]] as [string, number][]) ok(`"${s}" = ${n}`, numbersIn(s).includes(n), numbersIn(s));
  ok("année seule ignorée", numbersIn("in 2027 we start").length === 0, numbersIn("in 2027 we start"));

  console.log("\nValeurs");
  const one = (field: string, value: string, quote: string) => checkFacts([{ field, value, quote }], turns, ctx, MEETING);
  ok("budget identifié, pas approuvé", one("budget_confirmed", "identified", "we have a budget of 20k euros, but it is not approved yet").facts[0]?.value === "Budget identified but not approved");
  ok("valeur hors liste refusée", one("budget_confirmed", "huge", "we have a budget of 20k euros").rejected[0]?.reason === "value_not_allowed");
  ok("montant lu dans la phrase", one("estimated_budget", "20000", "we have a budget of 20k euros").facts[0]?.currency === "EUR");
  ok("montant absent de la phrase refusé", one("estimated_budget", "25000", "we have a budget of 20k euros").rejected[0]?.reason === "number_not_in_quote");
  ok("deux nombres refusés", one("estimated_number_of_coachees", "120", "It could be between 100 and 120 managers").rejected[0]?.reason === "several_numbers");
  ok("prix par personne refusé", one("estimated_budget", "150", "We have a budget of 150 euros per person").rejected[0]?.reason === "unit_price", one("estimated_budget", "150", "We have a budget of 150 euros per person"));
  ok("nombre de coachés accepté", one("estimated_number_of_coachees", "120", "We want to train 120 managers on feedback").facts[0]?.value === "120");
  ok("date de décision -> tranche", one("timeline", "2027-01-15", "The decision will be made on 15 January by our HR director").facts[0]?.value === "1-3 mois");
  ok("date passée refusée", one("timeline", "2026-01-15", "The decision will be made on 15 January").rejected[0]?.reason === "date_in_the_past");
  ok("tranche +6 mois", timelineBucket("2027-09-01", MEETING) === "+6 mois");
  ok("autre devise : pas proposée", toProposals({ facts: one("estimated_budget", "30000", "We have 30k dollars for the pilot").facts } as CallFacts, "EUR").proposals.length === 0);
  ok("même devise : proposée", toProposals({ facts: one("estimated_budget", "30000", "We have 30k dollars for the pilot").facts } as CallFacts, "USD").proposals.length === 1);
  const two = checkFacts([{ field: "required_languages", value: "french", quote: "We want to train 120 managers" }, { field: "required_languages", value: "english", quote: "We want to train 120 managers" }], turns, ctx, MEETING);
  ok("deux langues : aucune écrite", two.facts.length === 0, two);
  ok("outils : nom cité dans la phrase", one("tools_they_use", "Workday, Microsoft Teams", "We use Workday and Microsoft Teams everywhere").facts.length === 1, one("tools_they_use", "Workday, Microsoft Teams", "We use Workday and Microsoft Teams everywhere"));
  ok("outils : nom absent de la phrase refusé", one("tools_they_use", "Workday, Slack", "We use Workday and Microsoft Teams everywhere").rejected[0]?.reason === "name_not_in_quote");
  ok("2000 est un nombre, pas une année", numbersIn("un peu plus de 2000").includes(2000));
  ok("champ interdit refusé (amount)", one("amount", "20000", "we have a budget of 20k euros").rejected[0]?.reason === "unknown_field");
  ok("prochaine étape dite par nous, datée", checkNextStep({ action: "Send demo access", date: "2026-12-15", quote: "I will send you the demo access before 15 December" }, turns, ctx, MEETING)?.value === "15 Dec 2026: Send demo access");

  ok("nombre en lettres", one("estimated_number_of_coachees", "120", "We want to train 120 managers on feedback").facts.length === 1);
  const multi = checkFacts([{ field: "target_population", value: "120 managers", quotes: ["We want to train 120 managers on feedback", "It could be between 100 and 120 managers in fact"] }], turns, ctx, MEETING);
  ok("deux phrases pour un champ texte", multi.facts.length === 1, multi);
  const badMulti = checkFacts([{ field: "target_population", value: "120 managers", quotes: ["We want to train 120 managers on feedback", "this sentence was never said"] }], turns, ctx, MEETING);
  ok("une phrase inventée parmi deux : refusé", badMulti.facts.length === 0);

  console.log("\nDates de la prochaine étape");
  ok("quantième dit", dateInQuote("2026-12-15", "je vous envoie l'invitation pour le mardi 15 à 14h", MEETING));
  ok("vague : pas de date", !dateInQuote("2026-12-14", "I can send you this before the Christmas holidays, like in the next two weeks", MEETING));
  ok("heure pas prise pour un jour", !dateInQuote("2026-12-14", "on se voit à 14h", MEETING));
  ok("fin de semaine = vendredi", dateInQuote("2026-12-04", "we'll send you a quote by the end of this week", "2026-11-30T10:00:00Z"));
  ok("jour de semaine faux refusé", !dateInQuote("2026-12-09", "let's talk on Monday", MEETING));

  console.log("\nEntreprise du call = nom de la carte");
  const call = (meetingTitle: string | null, ...externalEmails: string[]) => ({ meetingTitle, externalEmails });
  ok("Helpline par le titre", nameMatchStrength("Helpline - New Deal", call("Point de syncro Coachello x Helpline")) > 0);
  ok("Helpline par l'email", nameMatchStrength("Helpline - New Deal", call(null, "nicolas@helpline.fr")) > 0);
  ok("Scania (France)", nameMatchStrength("Scania (France) - New Deal", call("Coachello x Scania France")) > 0);
  ok("Scc et SCC", nameMatchStrength("Scc - New Deal", call("Coachello x SCC France")) > 0);
  ok("BUT, pas le mot anglais but", nameMatchStrength("BUT - New Deal", call("Nice but short call")) === 0 && nameMatchStrength("BUT - New Deal", call("BUT x Coachello")) > 0);
  ok("Microsoft Teams n'est pas Microsoft", nameMatchStrength("Microsoft", call("Microsoft Teams meeting")) === 0);
  ok("adresse gmail ignorée", domainLabel("x@gmail.com") === null);
  ok("le nom le plus précis gagne", bestNameMatch([{ id: "1", dealname: "Onet - New Deal" }, { id: "2", dealname: "Onet Propreté Et Services - New Deal" }], call("Onet Propreté et Services x Coachello"))?.id === "2");
  ok("deux cartes du même nom : on demande", bestNameMatch([{ id: "1", dealname: "Groupe Rocher" }, { id: "2", dealname: "Groupe Rocher - New Deal" }], call("Rocher x Coachello")) === null);
  ok("autre entreprise : rien", bestNameMatch([{ id: "1", dealname: "Helpline - New Deal" }], call("Coachello x Symrise AG")) === null);
  ok("mots utiles du nom", companyTokens("CEA Avril 2026- New Deal").join() === "cea", companyTokens("CEA Avril 2026- New Deal"));
  ok("présence par la voix", !externalSpoke(turns.slice(0, 1), ctx) && externalSpoke([{ speaker: "Khattak, Patrick", text: "word ".repeat(60) }], ctx));

  console.log("\nSaisies humaines");
  const own = (value: string, meetingAt = "2026-11-20T10:00:00Z", kind: "write" | "revert" = "write"): OwnFieldWrite => ({ kind, value, meetingAt, analysisId: "x" });
  const d = (o: Partial<Parameters<typeof decideField>[0]>) => decideField({ field: "needs", current: null, proposed: "New need", currentSetAt: null, ownWrites: [], meetingAt: MEETING, ...o });
  ok("champ vide : écrit", d({}).action === "write");
  ok("'-' compte comme vide", isBlankField("-") && isBlankField("/") && isBlankField("n/a") && !isBlankField("Teams"));
  ok("saisie humaine gardée", d({ current: "Human text" }).reason === "human_value");
  ok("valeur CoachelloHQ mise à jour", d({ current: "Old AI", ownWrites: [own("Old AI")] }).reason === "own_value");
  ok("valeur CoachelloHQ modifiée par une personne gardée", d({ current: "Old AI, fixed", ownWrites: [own("Old AI")] }).reason === "human_value");
  ok("champ vidé par quelqu'un laissé vide", d({ current: "", ownWrites: [own("Old AI")] }).reason === "cleared_by_someone");
  ok("champ remis à vide par nous : libre", d({ current: "", ownWrites: [own("", MEETING, "revert"), own("Old AI")] }).action === "write");
  ok("call plus ancien n'écrase pas un plus récent", d({ current: "Recent", ownWrites: [own("Recent", "2026-12-03T10:00:00Z")] }).reason === "newer_call");
  ok("même valeur : rien", d({ current: "new  need" }).reason === "unchanged");
  ok("Next step d'avant le call remplacé", d({ field: "hs_next_step", current: "Old", currentSetAt: "2026-11-25T10:00:00Z" }).reason === "stale_next_step");
  ok("Next step d'après le call gardé", d({ field: "hs_next_step", current: "Newer", currentSetAt: "2026-12-02T15:00:00Z" }).reason === "human_value");
  ok("autre champ d'avant le call gardé quand même", d({ current: "Old", currentSetAt: "2026-11-25T10:00:00Z" }).reason === "human_value");

  console.log("\nNotes");
  const html = renderNoteHtml({ date: MEETING, meetingTitle: "Acme <x> & co", sections: [{ title: "Next step", lines: ["Call — back"] }], link: null });
  ok("note reconnue (HTML)", isSalesOsNote(html));
  ok("note reconnue (aperçu texte)", isSalesOsNote(html.replace(/<[^>]+>/g, " ")));
  ok("note Claap pas confondue", !isSalesOsNote("<p>HBS x Coachello on 2026-12-02</p><p>CoachelloHQ recap</p>".repeat(3).replace(/^/, "Participants: ")));
  ok("HTML échappé, pas de tiret long", html.includes("&lt;x&gt; &amp; co") && !html.includes("—"));

  console.log(failures ? `\n${failures} contrôle(s) en échec` : "\nTout est bon.");
  if (failures) process.exit(1);
}

// ── dry ─────────────────────────────────────────────────────────────────────

const text = (html: string) => html.replace(/<li>/g, "\n  - ").replace(/<\/p>|<br>/g, "\n").replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\n{2,}/g, "\n").trim();

async function cmdDry() {
  const limit = Number(opt("limit") ?? 20);
  let q = db
    .from("sales_coach_analyses")
    .select("id, claap_recording_id, hubspot_deal_id, audience, meeting_title, meeting_started_at, meeting_kind, meeting_recap, transcript_text, recorder_email, internal_emails, participants, deal_match_method, presence_verdict, deal_score_change, deal_snapshot")
    .eq("status", "done")
    .not("hubspot_deal_id", "is", null)
    .not("transcript_text", "is", null)
    .order("meeting_started_at", { ascending: false })
    .limit(limit);
  if (opt("id")) q = q.eq("id", opt("id") as string);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  const out: unknown[] = [];
  for (const r of (data ?? []) as unknown[]) {
    const row = r as {
      id: string; hubspot_deal_id: string; audience: "prospect" | "client"; meeting_title: string; meeting_started_at: string; meeting_kind: string | null;
      meeting_recap: never; transcript_text: string; recorder_email: string | null; internal_emails: string[] | null;
      participants: { name?: string | null; email?: string | null; attended?: boolean | null }[] | null; deal_match_method: string | null; presence_verdict: string | null;
      deal_score_change: { before?: number | null; model_before?: string | null } | null; deal_snapshot: { name?: string | null } | null;
    };
    const transcript = row.transcript_text.slice(0, 150_000);
    const prospect = row.audience === "prospect";
    const { data: prior } = await db
      .from("sales_coach_analyses")
      .select("meeting_title, meeting_started_at, analysis")
      .eq("hubspot_deal_id", row.hubspot_deal_id)
      .eq("status", "done")
      .lt("meeting_started_at", row.meeting_started_at)
      .order("meeting_started_at", { ascending: false })
      .limit(5);
    const previousContext = ((prior ?? []) as { meeting_title: string; meeting_started_at: string; analysis: { summary?: string } | null }[])
      .map((p) => `- [${p.meeting_started_at?.slice(0, 10)}] ${p.meeting_title} : ${(p.analysis?.summary ?? "").slice(0, 200)}`)
      .join("\n");
    const facts = await extractCallFacts({
      transcript,
      withFields: prospect,
      meetingTitle: row.meeting_title,
      meetingStartedAt: row.meeting_started_at,
      previousContext: previousContext || "Aucun meeting précédent.",
      speakers: { recorderEmail: row.recorder_email, internalEmails: row.internal_emails, participants: row.participants },
      userId: null,
      lang: detectOutputLang(row.transcript_text),
    });

    const speakers = await loadSpeakerContext({ recorderEmail: row.recorder_email, internalEmails: row.internal_emails, participants: row.participants });
    const spoke = externalSpoke(parseTurns(transcript), speakers);
    const deal = await readGuardDeal(row.hubspot_deal_id).catch(() => null);
    let sure = "";
    let html = "";
    let changes: Awaited<ReturnType<typeof previewCallFields>>["changes"] = [];
    let skipped: Awaited<ReturnType<typeof previewCallFields>>["skipped"] = [];
    if (prospect && deal && isSalesMotionPipeline(deal.pipeline) && !isClosedStage(deal.dealstage)) {
      const m = await evaluateSureMatch({
        dealId: deal.id, method: row.deal_match_method, participants: row.participants ?? [], presenceVerdict: spoke ? "external" : row.presence_verdict, audience: row.audience, meetingKind: row.meeting_kind, meetingTitle: row.meeting_title, inR1: deal.dealstage === "6476869839",
        externalEmails: (row.participants ?? []).map((p) => (p.email ?? "").toLowerCase()).filter(Boolean),
      });
      sure = m.sure ? "sure" : `needs a ✅ (${m.reasons.join(", ")})`;
      const p = (await hubspotFetch<{ properties: Record<string, string | null> }>(`/crm/v3/objects/deals/${deal.id}?properties=amount,closedate,deal_currency_code`)).properties;
      const { proposals, warnings } = toProposals(facts, p.deal_currency_code);
      ({ changes, skipped } = await previewCallFields(deal.id, proposals, row.meeting_started_at));
      const { data: sc } = await db.from("deal_scores").select("score, kuna").eq("deal_id", deal.id).maybeSingle();
      const { sanitizeKuna } = await import("@/lib/deals/kuna");
      const s = sc as { score: { total: number; components?: { key?: string; note?: string }[] } | null; kuna: unknown } | null;
      html = renderNoteHtml({
        date: row.meeting_started_at, meetingTitle: row.meeting_title, link: null,
        sections: prospectSections({
          facts, recap: row.meeting_recap, changes, skipped, warnings,
          score: s?.score ? { total: Math.round(s.score.total), previous: row.deal_score_change?.before ?? null, notes: Object.fromEntries((s.score.components ?? []).filter((c) => c.key && c.note).map((c) => [c.key as string, c.note as string])), kuna: sanitizeKuna(s.kuna) } : null,
          deal: { amount: p.amount ? Number(p.amount) : null, closeDate: p.closedate || null, currency: p.deal_currency_code || null },
        }),
      });
    } else if (!prospect) {
      const c = await evaluateClientCard({ dealId: row.hubspot_deal_id, method: row.deal_match_method, participants: row.participants ?? [], presenceVerdict: spoke ? "external" : row.presence_verdict, meetingTitle: row.meeting_title });
      sure = c.sure ? "sure" : `no note (${c.reason})`;
      html = renderNoteHtml({ date: row.meeting_started_at, meetingTitle: row.meeting_title, link: null, sections: clientSections(facts, row.meeting_recap) });
    } else sure = "closed or unreadable card: nothing written";

    console.log(`\n${"=".repeat(90)}\n${row.meeting_title} (${row.meeting_started_at.slice(0, 10)}, ${row.audience}) - card: ${deal?.dealname ?? "?"} - ${sure}${facts.error ? ` - ERROR ${facts.error}` : ""}`);
    for (const c of changes) console.log(`  + ${c.field} = ${c.value}   [${c.reason}]\n      "${c.quote}"`);
    for (const s of skipped) console.log(`  = ${s.field}: kept "${s.current ?? ""}" [${s.reason}], call says ${s.value}`);
    for (const x of facts.rejected) console.log(`  x ${x.field} = ${x.value}   [${x.reason}]\n      "${x.quote}"`);
    if (html) console.log(`\n${text(html)}`);
    out.push({ id: row.id, title: row.meeting_title, date: row.meeting_started_at, audience: row.audience, card: deal?.dealname ?? null, dealId: row.hubspot_deal_id, sure, error: facts.error ?? null, changes, skipped, rejected: facts.rejected, note: html });
  }
  if (opt("json")) writeFileSync(opt("json") as string, JSON.stringify(out, null, 2));
}

// ── live (carte TEST) ───────────────────────────────────────────────────────

async function cmdLive() {
  const dealId = opt("deal");
  if (!dealId) throw new Error("--deal ID is required (a TEST card)");
  const deal = await readGuardDeal(dealId);
  if (!isTestDealName(deal.dealname)) throw new Error(`${deal.dealname} is not a TEST card`);
  const { data } = await db.from("sales_coach_analyses").select("id").like("claap_recording_id", "rec_test_%").eq("hubspot_deal_id", dealId).limit(1).maybeSingle();
  const analysisId = (data?.id as string | undefined) ?? crypto.randomUUID();
  const before = new Date().toISOString();
  const common = { dealId, meetingAt: before, via: "test_script" as const, actor: "test-call-publish", analysisId, matchSure: true };
  const read = async () => (await hubspotFetch<{ properties: Record<string, string | null> }>(`/crm/v3/objects/deals/${dealId}?properties=budget_confirmed,needs,hs_next_step,notes_last_updated,num_notes`)).properties;
  console.log("avant", await read());

  const w = await writeCallFields({ ...common, proposals: [{ field: "budget_confirmed", value: "Budget identified but not approved", quote: "test quote for the budget" }, { field: "needs", value: "TEST need from call", quote: "test quote for the need" }] });
  ok("champs écrits", w.ok && w.changes.length > 0, w);
  console.log("après", await read());

  const note = { dealId, analysisId, at: before, triggeredBy: "test_script" as const, actor: "test-call-publish", mode: "test", isTest: true };
  const body = (t: string) => renderNoteHtml({ date: before, meetingTitle: t, sections: [{ title: "Where it stands", lines: [{ label: "Score", text: "TEST" }] }], link: null });
  const n1 = await upsertCallNote({ ...note, bodyHtml: body("TEST call") });
  ok("note postée", n1.ok && !n1.updated, n1);
  const n2 = await upsertCallNote({ ...note, bodyHtml: body("TEST call, analyzed again") });
  ok("ré-analyse : même note mise à jour", n2.ok && n2.updated && n1.ok && n2.noteId === n1.noteId, n2);
  if (n1.ok) {
    const back = await hubspotFetch<{ properties: Record<string, string>; associations?: { deals?: { results: { id: string }[] } } }>(`/crm/v3/objects/notes/${n1.noteId}?properties=hs_note_body,hs_timestamp,hubspot_owner_id&associations=deals`);
    ok("note liée à la carte, sans owner", !!back.associations?.deals?.results.some((x) => x.id === dealId) && !back.properties.hubspot_owner_id, back);
    ok("note reconnue après passage par HubSpot", isSalesOsNote(back.properties.hs_note_body), back.properties.hs_note_body);
    const previews = await fetchEngagementPreviews([n1.noteId]).catch((e) => `error ${e}`);
    ok("note ignorée par le score", Array.isArray(previews) && previews.length === 0, previews);
    const raw = await hubspotFetch<{ results?: { properties: Record<string, string> }[] }>("/crm/v3/objects/engagements/batch/read", "POST", { inputs: [{ id: n1.noteId }], properties: ["hs_body_preview"] });
    console.log("  aperçu HubSpot :", JSON.stringify(raw.results?.[0]?.properties.hs_body_preview ?? null)?.slice(0, 90));
    ok("note ignorée par le chat coach", !(await fetchDealExchanges(dealId)).exchanges.some((e) => e.body.includes("CoachelloHQ recap")));
  }
  console.log("note : date attendue", before, "| notes_last_updated", (await read()).notes_last_updated);
  if (argv.includes("--keep")) return;

  const r = await revertCallFields({ dealId, analysisId, actor: "test-call-publish" });
  ok("champs remis à leur valeur d'avant", r.ok, r);
  const a = await archiveCallNote({ dealId, analysisId, actor: "test-call-publish", isTest: true });
  ok("note retirée", a.ok, a);
  console.log("fin", await read());
  if (failures) process.exit(1);
}

if (command === "check") cmdCheck();
else if (command === "dry") await cmdDry();
else if (command === "live") await cmdLive();
else console.log("Commandes : check | dry [--limit N] [--id ID] [--json FICHIER] | live --deal ID [--keep]");

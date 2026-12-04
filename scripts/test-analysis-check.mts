// Banc des contrôles en code de l'analyse Sales Coach (04/12/2026) : temps de
// parole sur la transcription texte, citations vérifiées, horodatages des
// moments clés, puces du récap, sortie de l'outil en listes à clé.
// Aucun appel réseau, aucune écriture.
//
// Usage :
//   node --no-warnings --import ./scripts/ts-hooks/register.mjs scripts/test-analysis-check.mts

import assert from "node:assert/strict";
import { findQuoteBlock, normalizeRecapBullets, verifyAnalysisQuotes } from "@/lib/sales-coach/analysis-check";
import { computeTalkRatioFromText, parseTimedLines, speakerBlocks } from "@/lib/sales-coach/talk-ratio";
import { renderMeetingFacts } from "@/lib/sales-coach/meeting-context";
import { analysisFromToolInput, strictSchema, type AnySalesCoachAnalysis } from "@/lib/guides/sales-coach";
import type { SpeakerContext } from "@/lib/sales-coach/call-facts-check";

let passed = 0;
const test = (name: string, fn: () => void) => {
  fn();
  passed++;
  console.log(`ok - ${name}`);
};

const transcript = [
  "00:00 Julie Huber: Hello Isabella, thanks for joining. So today, um, I will walk you through the partnership, then the platform.",
  "00:20 Isabella Bei: Perfect, that works for me.",
  "00:25 Julie Huber: Great. So the platform has three parts. First the coaching sessions, then the role plays, and finally the dashboards that your managers will use every week to follow the goals.",
  "03:10 Julie Huber: And the dashboard shows which actions were done after each session, so you can follow adoption.",
  "03:40 Isabella Bei: That's really good. How do we want to monitor the goal setting?",
  "04:00 speaker_2: Sorry, can you hear me?",
  "01:05:30 Isabella Bei: I would love to have a monthly meeting with you after the kickoff.",
  "01:06:00 Julie Huber: Sure, let's do that.",
].join("\n");

const ctx: SpeakerContext = {
  internalNames: ["Julie Huber", "Arthur Czernichow"],
  internalEmails: ["julie@coachello.io"],
  externals: [{ name: "Isabella Bei", email: "i.bei@kaizengaming.com" }],
};

test("horodatage au-delà d'une heure lu en heures", () => {
  const lines = parseTimedLines(transcript);
  assert.equal(lines.length, 8);
  assert.equal(lines[6].seconds, 3930);
  assert.equal(lines[1].seconds, 20);
});

test("blocs : répliques consécutives d'une même personne réunies", () => {
  const blocks = speakerBlocks(parseTimedLines(transcript));
  assert.equal(blocks[2].speaker, "Julie Huber");
  assert.match(blocks[2].text, /three parts.*follow adoption/);
});

test("citation exacte trouvée, ponctuation et hésitations ignorées", () => {
  const blocks = speakerBlocks(parseTimedLines(transcript));
  assert.equal(findQuoteBlock("So today, I will walk you through the partnership", blocks), 0);
  assert.equal(findQuoteBlock("« How do we want to monitor the goal setting. »", blocks), 3);
  assert.equal(findQuoteBlock("the coaching sessions... finally the dashboards", blocks), 2);
});

test("citation recousue ou inventée refusée", () => {
  const blocks = speakerBlocks(parseTimedLines(transcript));
  assert.equal(findQuoteBlock("I would love to have a monthly meeting. How do we want to monitor", blocks), null);
  assert.equal(findQuoteBlock("We have a 70% adoption target for next year", blocks), null);
  assert.equal(findQuoteBlock("ok", blocks), null);
});

test("temps de parole : Coachello, externe, voix non identifiée, monologue", () => {
  const talk = computeTalkRatioFromText(transcript, ctx);
  assert.ok(talk);
  assert.equal(talk.source, "transcript_text");
  assert.ok(talk.internal_pct > talk.external_pct);
  assert.ok((talk.unknown_pct ?? 0) >= 0);
  assert.equal(talk.by_speaker.find((s) => s.name === "speaker_2")?.side, "unknown");
  assert.equal(talk.by_speaker.find((s) => s.name === "Isabella Bei")?.side, "external");
  // Les 2 lignes de 00:25 et 03:10 : un seul bloc, plafonné par le nombre de mots (pas 3 min de silence).
  assert.ok((talk.longest_internal_monologue?.seconds ?? 0) < 120);
});

test("bloc Faits du meeting : date avec jour et année, partenaire signalé", () => {
  const talk = computeTalkRatioFromText(transcript, ctx);
  const facts = renderMeetingFacts({
    meetingStartedAt: "2026-12-04T09:30:00Z",
    ctx,
    participants: [{ name: "Isabella Bei", email: "i.bei@kaizengaming.com" }, { name: "Jo Russell", email: "jrussell@gpstrategies.com" }],
    recorderEmail: "julie@coachello.io",
    dealCompanyDomain: "kaizengaming.com",
    talk,
  });
  assert.match(facts, /vendredi 4 décembre 2026/);
  assert.match(facts, /jrussell@gpstrategies\.com\) \[autre société que celle du deal\]/);
  assert.match(facts, /Mène le call côté Coachello : Julie Huber/);
});

test("analyse : evidence inventée effacée, moments clés recalés sur la transcription", () => {
  const analysis = {
    axes: {
      opening: { score: 7, notes: "", evidence: "I will walk you through the partnership, then the platform", explanation: "", recommendation: "" },
      discovery: { score: 4, notes: "", evidence: "What are your 2027 priorities?", explanation: "", recommendation: "" },
    },
    key_moments: [
      { timestamp_seconds: 66, kind: "next_step", label: "Monthly meeting", quote: "I would love to have a monthly meeting with you" },
      { timestamp_seconds: 10, kind: "expansion", label: "Invented", quote: "Let's expand to the whole group" },
      { timestamp_seconds: 0, kind: "expansion", label: "Dashboards", quote: "the dashboard shows which actions were done" },
    ],
  } as unknown as AnySalesCoachAnalysis;
  const { analysis: out, stats } = verifyAnalysisQuotes(analysis, transcript);
  assert.equal(stats?.evidence_cleared, 1);
  assert.equal(out.axes.discovery.evidence, "");
  assert.equal(out.key_moments?.length, 2);
  assert.equal(out.key_moments?.[0].timestamp_seconds, 25);
  assert.equal(out.key_moments?.[0].kind, "pivot");
  assert.equal(out.key_moments?.[1].timestamp_seconds, 3930);
});

test("récap : chaque ligne en puce", () => {
  assert.equal(normalizeRecapBullets("Premier point\n- Deuxième\n• Troisième"), "- Premier point\n- Deuxième\n- Troisième");
});

test("sortie de l'outil en listes à clé remise en forme nommée", () => {
  const raw = {
    meeting_kind: "demo",
    axes: [
      { axis: "opening", score: 6, notes: "a", evidence: "", explanation: "", recommendation: "" },
      { axis: "opening", score: 9, notes: "doublon", evidence: "", explanation: "", recommendation: "" },
    ],
    meddic: [{ dimension: "metrics", score: 3, notes: "", evidence: "", explanation: "", recommendation: "" }],
    bosche: { dimensions: [{ dimension: "business", score: 0, notes: "N/A", recommendation: "" }], trigger_identified: null, exit_criteria_met: false },
  };
  const out = analysisFromToolInput(raw) as { axes: Record<string, { score: number; axis?: string }>; meddic: Record<string, { score: number }>; bosche: Record<string, unknown> };
  assert.equal(out.axes.opening.score, 6);
  assert.equal(out.axes.opening.axis, undefined);
  assert.equal(out.meddic.metrics.score, 3);
  assert.equal((out.bosche.business as { score: number }).score, 0);
  assert.equal(out.bosche.exit_criteria_met, false);
  // Une analyse déjà nommée (stockée, anciens modèles) passe telle quelle.
  const legacy = { axes: { opening: { score: 5 } } };
  assert.deepEqual(analysisFromToolInput(legacy), { axes: { opening: { score: 5 } } });
});

test("schéma strict : additionalProperties false et tout en required", () => {
  const s = strictSchema({ type: "object", properties: { a: { type: "object", properties: { b: { type: "string" } } }, c: { type: "array", items: { type: "object", properties: { d: { type: "number" } } } } } });
  const root = s as unknown as { additionalProperties: boolean; required: string[]; properties: { a: { additionalProperties: boolean; required: string[] }; c: { items: { additionalProperties: boolean } } } };
  assert.equal(root.additionalProperties, false);
  assert.deepEqual(root.required, ["a", "c"]);
  assert.deepEqual(root.properties.a.required, ["b"]);
  assert.equal(root.properties.c.items.additionalProperties, false);
});

console.log(`\n${passed} tests passed`);

// Après un call : remplit les champs du deal HubSpot et poste une note courte
// dans ses activités (décisions d'Arthur du 03/12/2026).
//
//  - call de vente : appelé par card-flow.ts une fois la carte sûre, ou après le
//    ✅ / le bouton. Champs + note, sans IA (les faits sont déjà lus et vérifiés
//    par call-facts.ts pendant l'analyse) ;
//  - call client : appelé par run-analysis.ts. Note seulement, et seulement si la
//    carte client est sûre (evaluateClientCard).
// Écritures : lib/hubspot/deal-writes.ts (champs) et note-writes.ts (note),
// réglages call_fields_write et call_note_write. Le résultat est rangé dans
// sales_coach_analyses.hubspot_publish. Ne lève jamais.

import { db } from "@/lib/db";
import { hubspotFetch } from "@/lib/hubspot";
import { gateByMode, loadCutoverState } from "@/lib/hubspot/cutover";
import { CALL_FIELD_LABELS, callFieldDisplay, type CallField } from "@/lib/hubspot/call-fields";
import {
  REFUSAL_LABELS,
  previewCallFields,
  readGuardDeal,
  revertCallFields,
  writeCallFields,
  type CallFieldChange,
  type CallFieldProposal,
  type CallFieldSkip,
  type GuardDeal,
} from "@/lib/hubspot/deal-writes";
import { NOTE_REFUSAL_LABELS, archiveCallNote, upsertCallNote } from "@/lib/hubspot/note-writes";
import { isClosedStage, isLostStage, isSalesMotionPipeline, isTestDealName } from "@/lib/hubspot/pipeline-model";
import { SALESOS_NOTE_TITLE } from "@/lib/hubspot/salesos-notes";
import { escapeHtml, htmlLink } from "@/lib/hubspot/task-writes";
import { CRITERION_GOALS, SCORE_BAND_DISPLAY, computeBantScore, isBantComponents, scoreBand } from "@/lib/deals/bant";
import { sanitizeKuna } from "@/lib/deals/kuna";
import { stripEmDashes } from "@/lib/no-em-dash";
import type { CallFacts } from "./call-facts";
import { isTestRecording, evaluateClientCard } from "./deal-match";
import type { MeetingRecap } from "./meeting-recap";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const appUrl = () => (process.env.NEXT_PUBLIC_APP_URL || process.env.URL || "").replace(/\/$/, "");

export interface CallPublish {
  at: string;
  deal_id: string;
  audience: "prospect" | "client";
  note_id: string | null;
  /** posted / updated, ou la raison (anglais) pour laquelle aucune note n'est partie. */
  note: string;
  fields: { field: CallField; label: string; value: string; display: string; quote: string; previous: string | null; reason: string }[];
  kept: { field: CallField; label: string; current: string | null; proposed: string; display: string; quote: string; reason: string }[];
  /** Raison (anglais) si aucun champ ne pouvait être écrit. */
  fields_refused: string | null;
}

interface PublishRow {
  id: string;
  claap_recording_id: string | null;
  hubspot_deal_id: string | null;
  audience: string | null;
  meeting_title: string | null;
  meeting_started_at: string | null;
  meeting_recap: MeetingRecap | null;
  deal_match_method: string | null;
  presence_verdict: string | null;
  deal_score_change: { before?: number | null; model_before?: string | null } | null;
  participants: { name?: string | null; email?: string | null; attended?: boolean | null }[] | null;
  call_facts: CallFacts | null;
  hubspot_publish: CallPublish | null;
}

async function loadPublishRow(id: string): Promise<PublishRow | null> {
  const { data, error } = await db
    .from("sales_coach_analyses")
    .select("id, claap_recording_id, hubspot_deal_id, audience, meeting_title, meeting_started_at, meeting_recap, deal_match_method, presence_verdict, deal_score_change, participants, call_facts, hubspot_publish")
    .eq("id", id)
    .maybeSingle();
  // Migration call_publish.sql absente : rien n'est publié (échec fermé).
  if (error) throw new Error(`analysis unreadable (migration call_publish.sql?): ${error.message}`);
  return (data as PublishRow | null) ?? null;
}

async function savePublish(id: string, publish: CallPublish): Promise<void> {
  const { error } = await db.from("sales_coach_analyses").update({ hubspot_publish: publish }).eq("id", id);
  if (error) console.warn(`[call-publish] ${id} result not saved:`, error.message);
}

// ── Faits -> champs proposés ────────────────────────────────────────────────

/** Faits vérifiés -> champs. Un budget dans une autre devise que le deal n'est pas proposé. */
export function toProposals(facts: CallFacts | null, dealCurrency: string | null): { proposals: CallFieldProposal[]; warnings: string[] } {
  const proposals: CallFieldProposal[] = [];
  const warnings: string[] = [];
  for (const f of facts?.facts ?? []) {
    if (f.field === "estimated_budget") {
      const cur = f.currency ?? null;
      const deal = (dealCurrency || "EUR").toUpperCase();
      if (!cur || cur !== deal) {
        warnings.push(cur ? `Budget stated in ${cur}, the deal is in ${deal}: "${f.quote}"` : `Budget stated without a currency: "${f.quote}"`);
        continue;
      }
    }
    proposals.push({ field: f.field, value: f.value, quote: f.quote });
  }
  if (facts?.next_step) proposals.push({ field: "hs_next_step", value: facts.next_step.value, quote: facts.next_step.quote });
  return { proposals, warnings };
}

// ── Note ────────────────────────────────────────────────────────────────────

const dateLabel = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Paris" }).format(new Date(iso)).replace("Sept", "Sep");

type Line = string | { label: string; text: string };
interface Section {
  title: string;
  lines: Line[];
}

const bullets = (text: string | null | undefined, max = 3): string[] =>
  (text ?? "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*[-•*]\s*/, "").trim())
    .filter(Boolean)
    .slice(0, max);

const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, Math.max(s.slice(0, max).lastIndexOf(" "), max * 0.6)).replace(/[\s,;.:]+$/, "")}...`);

export function renderNoteHtml(input: { date: string; meetingTitle: string | null; sections: Section[]; link: string | null }): string {
  const safe = (s: string) => escapeHtml(stripEmDashes(s));
  const parts = [`<p><strong>${safe(`${SALESOS_NOTE_TITLE} - ${dateLabel(input.date)}`)}</strong>${input.meetingTitle ? `<br>${safe(input.meetingTitle)}` : ""}</p>`];
  for (const s of input.sections) {
    if (!s.lines.length) continue;
    const items = s.lines.map((l) => (typeof l === "string" ? `<li>${safe(l)}</li>` : `<li><strong>${safe(l.label)}:</strong> ${safe(l.text)}</li>`)).join("");
    parts.push(`<p><strong>${safe(s.title)}</strong></p><ul>${items}</ul>`);
  }
  if (input.link) parts.push(`<p>${htmlLink(input.link, "Open the call in CoachelloHQ")}</p>`);
  return parts.join("");
}

interface DealFacts {
  amount: number | null;
  closeDate: string | null;
  currency: string | null;
}

async function readDealFacts(dealId: string): Promise<DealFacts> {
  const res = await hubspotFetch<{ properties?: Record<string, string | null> }>(
    `/crm/v3/objects/deals/${encodeURIComponent(dealId)}?properties=amount,closedate,deal_currency_code`,
  );
  const p = res.properties ?? {};
  const amount = p.amount ? Number(p.amount) : null;
  return { amount: amount !== null && Number.isFinite(amount) ? amount : null, closeDate: p.closedate || null, currency: p.deal_currency_code || null };
}

interface ScoreView {
  total: number;
  previous: number | null;
  notes: Record<string, string>;
  kuna: ReturnType<typeof sanitizeKuna>;
}

/** Score du deal rangé dans CoachelloHQ (celui de ce call : il vient d'être rangé par card-flow). */
async function readScore(dealId: string, previous: number | null): Promise<ScoreView | null> {
  const { data } = await db.from("deal_scores").select("score, kuna").eq("deal_id", dealId).maybeSingle();
  const row = data as { score: { total?: number; components?: { key?: string; note?: string }[] } | null; kuna: unknown } | null;
  if (typeof row?.score?.total !== "number") return null;
  const components = row.score.components ?? [];
  return {
    total: Math.round(row.score.total),
    previous,
    notes: isBantComponents(components) ? Object.fromEntries(components.filter((c) => c.key && c.note).map((c) => [c.key as string, c.note as string])) : {},
    kuna: sanitizeKuna(row.kuna),
  };
}

const KEPT_REASON: Record<CallFieldSkip["reason"], string | null> = {
  unchanged: null,
  newer_call: null,
  human_value: "typed by a person, kept",
  cleared_by_someone: "emptied by a person, left empty",
};

export function prospectSections(input: {
  facts: CallFacts | null;
  recap: MeetingRecap | null;
  score: ScoreView | null;
  changes: CallFieldChange[];
  skipped: CallFieldSkip[];
  warnings: string[];
  deal: DealFacts;
  now?: Date;
}): Section[] {
  const { facts, recap, score, changes, skipped, deal } = input;
  const lang = facts?.lang ?? "en";

  const where: Line[] = [];
  if (score) {
    const delta = score.previous !== null && score.previous !== score.total ? `${score.previous} -> ${score.total}` : `${score.total}`;
    where.push({ label: "Score", text: `${delta}/100 (${SCORE_BAND_DISPLAY[scoreBand(score.total)]})` });
    if (score.kuna) for (const p of computeBantScore(score.kuna).pillars) {
      const note = score.notes[p.key]?.trim();
      where.push({ label: p.label, text: note ? clip(note, 120) : "no information yet" });
    }
  } else {
    where.push(...bullets(recap?.context, 2));
  }

  const missing: Line[] = [];
  if (score?.kuna) {
    // Les 3 critères non confirmés qui pèsent le plus (points encore à gagner).
    const open = computeBantScore(score.kuna).pillars.flatMap((p) => p.criteria).filter((c) => c.evidence !== "confirmed");
    open.sort((a, b) => b.weight - b.points - (a.weight - a.points));
    for (const c of open.slice(0, 3)) missing.push(CRITERION_GOALS[lang][c.key] ?? c.label);
  }

  const nextChange = changes.find((c) => c.field === "hs_next_step");
  const next: Line[] = facts?.next_step ? [facts.next_step.value] : bullets(recap?.next_steps, 2);
  if (nextChange?.reason === "stale_next_step" && nextChange.previous) next.push({ label: "Previous next step", text: clip(nextChange.previous, 160) });

  const updated: Line[] = changes.map((c) => ({ label: CALL_FIELD_LABELS[c.field], text: `${callFieldDisplay(c.field, c.value)} ("${clip(c.quote, 180)}")` }));

  const check: Line[] = [];
  if (deal.closeDate) {
    const t = Date.parse(deal.closeDate);
    if (Number.isFinite(t) && t < (input.now ?? new Date()).getTime() - 864e5) check.push(`Close Date is in the past (${dateLabel(deal.closeDate)})`);
  }
  const stated = [...changes, ...skipped].find((c) => c.field === "estimated_budget");
  if (stated && deal.amount && Math.abs(deal.amount - Number(stated.value)) > deal.amount * 0.2) {
    check.push(`Amount is ${deal.amount.toLocaleString("en-US")}, the prospect said ${Number(stated.value).toLocaleString("en-US")}`);
  }
  for (const s of skipped) {
    const why = KEPT_REASON[s.reason];
    if (!why) continue;
    check.push({ label: CALL_FIELD_LABELS[s.field], text: `${s.current ? `"${clip(callFieldDisplay(s.field, s.current), 90)}" ` : ""}${why}. In this call: ${callFieldDisplay(s.field, s.value)} ("${clip(s.quote, 140)}")` });
  }
  check.push(...input.warnings);

  return [
    { title: "Where it stands", lines: where },
    { title: "What changed in this call", lines: facts?.changes?.length ? facts.changes : bullets(recap?.need, 3) },
    { title: "Still missing", lines: missing },
    { title: "Next step", lines: next },
    { title: "Fields updated", lines: updated },
    { title: "To check", lines: check.slice(0, 6) },
  ];
}

export function clientSections(facts: CallFacts | null, recap: MeetingRecap | null): Section[] {
  return [
    { title: "Where it stands", lines: bullets(recap?.context, 2) },
    { title: "What changed in this call", lines: facts?.changes?.length ? facts.changes : bullets(recap?.need, 3) },
    { title: "Risks", lines: bullets(recap?.risks_competition, 3) },
    { title: "Opportunities", lines: bullets(recap?.opportunities, 2) },
    { title: "Next step", lines: facts?.next_step ? [facts.next_step.value] : bullets(recap?.next_steps, 3) },
  ];
}

// ── Publication ─────────────────────────────────────────────────────────────

export interface PublishInput {
  analysisId: string;
  via: "claap_call" | "confirmation";
  actor: string | null;
  /** Score avant ce call (déjà connu de l'analyse) ; sinon lu sur la ligne. */
  previousTotal?: number | null;
  /** Essai à blanc : rien n'est écrit, la note et les champs sont renvoyés. */
  preview?: boolean;
}

export interface PublishResult {
  publish: CallPublish | null;
  /** Pourquoi rien n'a été publié. */
  skipped?: string;
  noteHtml?: string;
}

const view = (changes: CallFieldChange[], skipped: CallFieldSkip[]): Pick<CallPublish, "fields" | "kept"> => ({
  fields: changes.map((c) => ({ field: c.field, label: CALL_FIELD_LABELS[c.field], value: c.value, display: callFieldDisplay(c.field, c.value), quote: c.quote, previous: c.previous, reason: c.reason })),
  kept: skipped
    .filter((s) => s.reason !== "unchanged")
    .map((s) => ({ field: s.field, label: CALL_FIELD_LABELS[s.field], current: s.current, proposed: s.value, display: callFieldDisplay(s.field, s.value), quote: s.quote, reason: s.reason })),
});

/** L'appelant garantit que le call concerne bien cette carte (rapprochement sûr ou confirmé). */
export async function publishSalesCall(input: PublishInput): Promise<PublishResult> {
  try {
    const row = await loadPublishRow(input.analysisId);
    if (!row?.hubspot_deal_id) return { publish: null, skipped: "no_deal" };
    // Analysé avant ce chantier : les calls passés ne sont pas repris.
    if (!row.call_facts && !input.preview) return { publish: null, skipped: "analyzed_before_feature" };
    const deal = await readGuardDeal(row.hubspot_deal_id);
    if (isClosedStage(deal.dealstage) || !isSalesMotionPipeline(deal.pipeline)) return { publish: null, skipped: "not_an_open_sales_card" };
    if (isTestRecording(row.claap_recording_id) !== isTestDealName(deal.dealname)) return { publish: null, skipped: "test_mismatch" };

    const meetingAt = row.meeting_started_at ?? new Date().toISOString();
    const dealFacts = await readDealFacts(deal.id);
    const { proposals, warnings } = toProposals(row.call_facts, dealFacts.currency);

    // 1. Champs.
    let changes: CallFieldChange[] = [];
    let skipped: CallFieldSkip[] = [];
    let fieldsRefused: string | null = null;
    if (input.preview) {
      ({ changes, skipped } = await previewCallFields(deal.id, proposals, meetingAt));
    } else {
      const res = await writeCallFields({ dealId: deal.id, proposals, meetingAt, via: input.via, actor: input.actor, analysisId: row.id, matchSure: true });
      if (res.ok) ({ changes, skipped } = res);
      else {
        fieldsRefused = REFUSAL_LABELS[res.reason];
        if (res.reason === "hubspot_error" || res.reason === "journal_unavailable") console.error(`[call-publish] fields of ${deal.id} not written:`, res.detail);
      }
    }
    // Ré-analyse du même call : ses champs sont déjà en place, la note continue de les citer.
    const before = row.hubspot_publish?.deal_id === deal.id ? row.hubspot_publish.fields : [];
    const shown: CallFieldChange[] = [
      ...changes,
      ...before
        .filter((f) => !changes.some((c) => c.field === f.field) && skipped.some((s) => s.field === f.field && s.reason === "unchanged" && s.value === f.value))
        .map((f) => ({ field: f.field, value: f.value, quote: f.quote, previous: f.previous, reason: f.reason as CallFieldChange["reason"] })),
    ];

    // 2. Note.
    const previous = input.previousTotal !== undefined ? input.previousTotal : row.deal_score_change?.model_before && row.deal_score_change.model_before !== "v1" ? (row.deal_score_change.before ?? null) : null;
    const score = await readScore(deal.id, previous);
    const html = renderNoteHtml({
      date: meetingAt,
      meetingTitle: row.meeting_title,
      sections: prospectSections({ facts: row.call_facts, recap: row.meeting_recap, score, changes: shown, skipped, warnings, deal: dealFacts }),
      link: appUrl() ? `${appUrl()}/sales-coach?id=${row.id}` : null,
    });
    const note = input.preview ? { id: null, text: "preview" } : await postNote({ deal, row, html, meetingAt, via: input.via, actor: input.actor });

    const publish: CallPublish = {
      at: new Date().toISOString(),
      deal_id: deal.id,
      audience: "prospect",
      note_id: note.id,
      note: note.text,
      ...view(shown, skipped),
      fields_refused: fieldsRefused,
    };
    if (!input.preview) await savePublish(row.id, publish);
    return { publish, noteHtml: html };
  } catch (e) {
    console.error(`[call-publish] ${input.analysisId} failed:`, errMsg(e));
    return { publish: null, skipped: errMsg(e) };
  }
}

/** Call client : note seulement, sur la carte client sûre. */
export async function publishClientCall(input: PublishInput): Promise<PublishResult> {
  try {
    const row = await loadPublishRow(input.analysisId);
    if (!row?.hubspot_deal_id) return { publish: null, skipped: "no_deal" };
    if (!row.call_facts && !input.preview) return { publish: null, skipped: "analyzed_before_feature" };
    const card = await evaluateClientCard({ dealId: row.hubspot_deal_id, method: row.deal_match_method, participants: row.participants ?? [], presenceVerdict: row.presence_verdict, meetingTitle: row.meeting_title });
    if (!card.sure) {
      const publish: CallPublish = { at: new Date().toISOString(), deal_id: row.hubspot_deal_id, audience: "client", note_id: null, note: card.reason, fields: [], kept: [], fields_refused: null };
      if (!input.preview) await savePublish(row.id, publish);
      return { publish, skipped: card.reason };
    }
    const deal = await readGuardDeal(card.dealId);
    if (isLostStage(deal.dealstage)) return { publish: null, skipped: "lost_card" };
    if (isTestRecording(row.claap_recording_id) !== isTestDealName(deal.dealname)) return { publish: null, skipped: "test_mismatch" };
    const meetingAt = row.meeting_started_at ?? new Date().toISOString();
    const html = renderNoteHtml({
      date: meetingAt,
      meetingTitle: row.meeting_title,
      sections: clientSections(row.call_facts, row.meeting_recap),
      link: appUrl() ? `${appUrl()}/sales-coach?id=${row.id}` : null,
    });
    const note = input.preview ? { id: null, text: "preview" } : await postNote({ deal, row, html, meetingAt, via: input.via, actor: input.actor });
    const publish: CallPublish = { at: new Date().toISOString(), deal_id: deal.id, audience: "client", note_id: note.id, note: note.text, fields: [], kept: [], fields_refused: null };
    if (!input.preview) await savePublish(row.id, publish);
    return { publish, noteHtml: html };
  } catch (e) {
    console.error(`[call-publish] client ${input.analysisId} failed:`, errMsg(e));
    return { publish: null, skipped: errMsg(e) };
  }
}

async function postNote(args: { deal: GuardDeal; row: PublishRow; html: string; meetingAt: string; via: PublishInput["via"]; actor: string | null }): Promise<{ id: string | null; text: string }> {
  const { deal, row } = args;
  let mode: string;
  try {
    mode = (await loadCutoverState()).values.call_note_write;
  } catch {
    return { id: null, text: REFUSAL_LABELS.settings_unavailable };
  }
  const gate = gateByMode(mode, deal.dealname);
  if (!gate.allowed) return { id: null, text: REFUSAL_LABELS[gate.reason] };
  // Le call avait déjà une note sur une autre carte (rattachement changé) : elle est retirée.
  const old = row.hubspot_publish;
  if (old?.note_id && old.deal_id !== deal.id) await archiveCallNote({ dealId: old.deal_id, analysisId: row.id, actor: args.actor, isTest: isTestDealName(deal.dealname) });
  const res = await upsertCallNote({
    dealId: deal.id,
    analysisId: row.id,
    bodyHtml: args.html,
    at: args.meetingAt,
    triggeredBy: args.via,
    actor: args.actor,
    mode,
    isTest: isTestDealName(deal.dealname),
  });
  if (res.ok) return { id: res.noteId, text: res.updated ? "updated" : "posted" };
  if (res.reason === "hubspot_error" || res.reason === "journal_unavailable") console.error(`[call-publish] note of ${deal.id} not written:`, res.detail);
  return { id: null, text: NOTE_REFUSAL_LABELS[res.reason] };
}

/**
 * Le call vient d'être rattaché à une autre carte : la note est retirée de
 * l'ancienne et ses champs reprennent leur valeur d'avant (sauf changement
 * depuis). Ne lève jamais.
 */
export async function unpublishCall(analysisId: string, oldDealId: string | null, actor: string | null): Promise<void> {
  if (!oldDealId) return;
  try {
    const deal = await readGuardDeal(oldDealId).catch(() => null);
    const isTest = isTestDealName(deal?.dealname);
    const row = await loadPublishRow(analysisId).catch(() => null);
    const noteDeal = row?.hubspot_publish?.deal_id ?? oldDealId;
    const note = await archiveCallNote({ dealId: noteDeal, analysisId, actor, isTest });
    if (!note.ok && note.reason !== "no_note") console.error(`[call-publish] note of ${noteDeal} not removed:`, note.detail ?? note.reason);
    const fields = await revertCallFields({ dealId: oldDealId, analysisId, actor });
    if (!fields.ok && fields.reason !== "nothing_to_write") console.error(`[call-publish] fields of ${oldDealId} not restored:`, fields.detail ?? fields.reason);
    if (row?.hubspot_publish) await db.from("sales_coach_analyses").update({ hubspot_publish: null }).eq("id", analysisId);
  } catch (e) {
    console.error(`[call-publish] unpublish ${analysisId} failed:`, errMsg(e));
  }
}

/** Libellés des champs mis à jour (ligne du récap Slack). */
export const updatedFieldLabels = (publish: CallPublish | null | undefined): string[] => (publish?.fields ?? []).map((f) => f.label);

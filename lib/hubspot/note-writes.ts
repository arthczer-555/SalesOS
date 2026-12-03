// Notes HubSpot publiées par CoachelloHQ dans les activités d'un deal après un
// call (décision du 03/12/2026). Même règle que deal-writes.ts et task-writes.ts :
// pas de ligne de journal, pas d'écriture ; un refus n'est jamais une exception.
//
// Une seule note par call et par carte (clé call_note:<carte>:<analyse>) : une
// nouvelle analyse met la note à jour, et une note supprimée par quelqu'un n'est
// jamais recréée. Pas d'owner sur la note : elle ne compte pas comme une
// activité du commercial.

import { hubspotFetch } from "@/lib/hubspot";
import { closeWrite, findWriteByDedupeKey, openWrite, releaseDedupeKey, type WriteTrigger } from "./write-log";

/** Type d'association HUBSPOT_DEFINED note -> deal. */
export const NOTE_TO_DEAL = 214;

export type NoteRefusalReason = "journal_unavailable" | "duplicate" | "deleted_by_someone" | "no_note" | "hubspot_error";
export type NoteResult<T extends object = object> = ({ ok: true } & T) | { ok: false; reason: NoteRefusalReason; detail?: string };

export const NOTE_REFUSAL_LABELS: Record<NoteRefusalReason, string> = {
  journal_unavailable: "Write log unavailable, nothing was written",
  duplicate: "Already being written",
  deleted_by_someone: "The note was deleted in HubSpot, it is not posted again",
  no_note: "No note was posted for this call",
  hubspot_error: "HubSpot returned an error",
};

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const refuse = (reason: NoteRefusalReason, detail?: string) => ({ ok: false as const, reason, ...(detail ? { detail } : {}) });
const isNotFound = (e: unknown) => /HubSpot 404/.test(errMsg(e));

export const callNoteKey = (dealId: string, analysisId: string) => `call_note:${dealId}:${analysisId}`;

export interface CallNoteInput {
  dealId: string;
  analysisId: string;
  bodyHtml: string;
  /** Début du call : la note se range à sa place dans la chronologie. */
  at: string;
  triggeredBy: WriteTrigger;
  actor: string | null;
  mode: string;
  isTest: boolean;
}

export async function upsertCallNote(input: CallNoteInput): Promise<NoteResult<{ noteId: string; updated: boolean }>> {
  const dedupeKey = callNoteKey(input.dealId, input.analysisId);
  let existing: Awaited<ReturnType<typeof findWriteByDedupeKey>>;
  try {
    existing = await findWriteByDedupeKey(dedupeKey);
  } catch (e) {
    return refuse("journal_unavailable", errMsg(e));
  }
  if (existing && (existing.status !== "done" || !existing.objectId)) return refuse("duplicate", "in progress, or interrupted: check the HubSpot write log");

  const base = {
    objectType: "notes" as const,
    triggeredBy: input.triggeredBy,
    actor: input.actor,
    mode: input.mode,
    isTest: input.isTest,
    after: { dealId: input.dealId, at: input.at, chars: input.bodyHtml.length },
    analysisId: input.analysisId,
  };

  if (existing?.objectId) {
    let log;
    try {
      log = await openWrite({ ...base, action: "call_note", objectId: existing.objectId });
    } catch (e) {
      return refuse("journal_unavailable", errMsg(e));
    }
    if (log.duplicate) return refuse("duplicate");
    try {
      await hubspotFetch(`/crm/v3/objects/notes/${encodeURIComponent(existing.objectId)}`, "PATCH", { properties: { hs_note_body: input.bodyHtml } });
      await closeWrite(log.id, { status: "done" });
      return { ok: true, noteId: existing.objectId, updated: true };
    } catch (e) {
      await closeWrite(log.id, { status: "failed", error: errMsg(e) });
      return isNotFound(e) ? refuse("deleted_by_someone") : refuse("hubspot_error", errMsg(e));
    }
  }

  let log;
  try {
    log = await openWrite({ ...base, action: "call_note", dedupeKey });
  } catch (e) {
    return refuse("journal_unavailable", errMsg(e));
  }
  if (log.duplicate) return refuse("duplicate");
  try {
    const res = await hubspotFetch<{ id: string }>("/crm/v3/objects/notes", "POST", {
      properties: { hs_timestamp: new Date(input.at).toISOString(), hs_note_body: input.bodyHtml },
      associations: [{ to: { id: input.dealId }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: NOTE_TO_DEAL }] }],
    });
    const noteId = String(res.id);
    await closeWrite(log.id, { status: "done", objectId: noteId });
    return { ok: true, noteId, updated: false };
  } catch (e) {
    await closeWrite(log.id, { status: "failed", error: errMsg(e) });
    return refuse("hubspot_error", errMsg(e));
  }
}

/** Retire la note d'un call (call déplacé vers une autre carte). HubSpot la garde 90 jours dans sa corbeille. */
export async function archiveCallNote(input: { dealId: string; analysisId: string; actor: string | null; isTest: boolean }): Promise<NoteResult<{ noteId: string }>> {
  const dedupeKey = callNoteKey(input.dealId, input.analysisId);
  try {
    const existing = await findWriteByDedupeKey(dedupeKey);
    if (!existing?.objectId) return refuse("no_note");
    const log = await openWrite({
      action: "call_note_archive",
      objectType: "notes",
      objectId: existing.objectId,
      triggeredBy: "manual",
      actor: input.actor,
      isTest: input.isTest,
      after: { dealId: input.dealId },
      analysisId: input.analysisId,
    });
    if (log.duplicate) return refuse("duplicate");
    // DELETE renvoie 204 sans corps : hubspotFetch lirait un JSON absent.
    const res = await fetch(`https://api.hubapi.com/crm/v3/objects/notes/${encodeURIComponent(existing.objectId)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${process.env.HUBSPOT_ACCESS_TOKEN}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok && res.status !== 204 && res.status !== 404) {
      const detail = `HubSpot ${res.status}`;
      await closeWrite(log.id, { status: "failed", error: detail });
      return refuse("hubspot_error", detail);
    }
    await closeWrite(log.id, { status: "done" });
    await releaseDedupeKey(dedupeKey);
    return { ok: true, noteId: existing.objectId };
  } catch (e) {
    return refuse("journal_unavailable", errMsg(e));
  }
}

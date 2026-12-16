// Contact owner écrit par le SalesOS (décision d'Arthur du 2026-12-11) : à la
// validation d'un lead, le Contact owner devient l'AE choisi par Quentin, même
// sur un contact qui existait déjà (créé par le formulaire ou par HubSpot
// Meetings, le cas général), et il suit la tâche d'appel en cas de réassignation.
// Avant, l'owner n'était posé qu'à la création du contact par le SalesOS : 5 des
// 7 leads validés entre le 30/11 et le 10/12 avaient un autre owner, ou aucun.
//
// Même règle que deal-writes / task-writes : pas de ligne de journal, pas
// d'écriture, et un refus n'est jamais une exception. Owner déjà en place :
// rien n'est écrit ni journalisé.

import { hubspotFetch } from "@/lib/hubspot";
import { closeWrite, openWrite, type WriteTrigger } from "./write-log";

export interface ContactOwnerContext {
  triggeredBy: WriteTrigger;
  actor: string | null;
  leadId?: string | null;
}

export type ContactOwnerResult =
  | { ok: true; changed: boolean; previousOwnerId: string | null }
  | { ok: false; error: string };

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Pose l'owner d'un contact HubSpot s'il est différent (lecture, journal, puis PATCH). */
export async function setContactOwner(contactId: string, ownerId: string, ctx: ContactOwnerContext): Promise<ContactOwnerResult> {
  const cid = contactId?.trim();
  const oid = ownerId?.trim();
  if (!cid || !oid) return { ok: false, error: "contact and owner are required" };

  let previous: string | null;
  try {
    const contact = await hubspotFetch<{ properties?: { hubspot_owner_id?: string | null } }>(
      `/crm/v3/objects/contacts/${encodeURIComponent(cid)}?properties=hubspot_owner_id`,
    );
    previous = contact.properties?.hubspot_owner_id?.trim() || null;
  } catch (e) {
    return { ok: false, error: `HubSpot read failed: ${errMsg(e)}` };
  }
  if (previous === oid) return { ok: true, changed: false, previousOwnerId: previous };

  let log;
  try {
    log = await openWrite({
      action: "contact_owner",
      objectType: "contacts",
      objectId: cid,
      triggeredBy: ctx.triggeredBy,
      actor: ctx.actor,
      isTest: false,
      before: { hubspot_owner_id: previous },
      after: { hubspot_owner_id: oid },
      leadId: ctx.leadId ?? null,
    });
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
  // Sans clé de réservation, openWrite ne renvoie jamais de doublon.
  if (log.duplicate) return { ok: false, error: "write already in progress" };

  try {
    await hubspotFetch(`/crm/v3/objects/contacts/${encodeURIComponent(cid)}`, "PATCH", { properties: { hubspot_owner_id: oid } });
    await closeWrite(log.id, { status: "done", objectId: cid });
    return { ok: true, changed: true, previousOwnerId: previous };
  } catch (e) {
    await closeWrite(log.id, { status: "failed", error: errMsg(e) });
    return { ok: false, error: `HubSpot returned an error: ${errMsg(e)}` };
  }
}

/**
 * Coche "Inbound lead accepted" sur le contact d'un lead validé (demande de
 * Gaëlle, décision d'Arthur du 2026-12-16). Le passage en MQL est fait par son
 * workflow HubSpot "[MQL] 2 - Manual validation", jamais ici.
 */
export async function markInboundLeadAccepted(contactId: string, ctx: ContactOwnerContext): Promise<{ ok: true } | { ok: false; error: string }> {
  const cid = contactId?.trim();
  if (!cid) return { ok: false, error: "contact is required" };
  const properties = { inbound_lead_accepted: "true" };

  let log;
  try {
    log = await openWrite({
      action: "inbound_lead_accepted",
      objectType: "contacts",
      objectId: cid,
      triggeredBy: ctx.triggeredBy,
      actor: ctx.actor,
      isTest: false,
      after: properties,
      leadId: ctx.leadId ?? null,
    });
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
  if (log.duplicate) return { ok: false, error: "write already in progress" };

  try {
    await hubspotFetch(`/crm/v3/objects/contacts/${encodeURIComponent(cid)}`, "PATCH", { properties });
    await closeWrite(log.id, { status: "done", objectId: cid });
    return { ok: true };
  } catch (e) {
    await closeWrite(log.id, { status: "failed", error: errMsg(e) });
    return { ok: false, error: `HubSpot returned an error: ${errMsg(e)}` };
  }
}

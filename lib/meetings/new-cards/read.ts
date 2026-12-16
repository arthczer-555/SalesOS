// Lecture HubSpot des cartes qui viennent d'être créées : propriétés, contacts,
// société primaire, et annuaire des owners (owner ID et user ID : le créateur
// d'un deal, hs_created_by_user_id, est un user, pas un owner).

import { hubspotFetch } from "@/lib/hubspot";

const DEAL_PROPS = [
  "dealname",
  "pipeline",
  "dealstage",
  "hubspot_owner_id",
  "hs_created_by_user_id",
  "booked_by",
  "r1_date",
  "origin",
  "outbound_channel",
  "sale_type",
  "hs_object_source_label",
  "createdate",
];
const MAX_CONTACTS = 5;
// Type d'association HUBSPOT_DEFINED deal -> company primaire.
const PRIMARY_COMPANY_TYPE = 5;

export interface NewDealContact {
  id: string;
  name: string | null;
  title: string | null;
  email: string | null;
}

export interface NewDeal {
  id: string;
  name: string;
  pipeline: string;
  stage: string;
  ownerId: string | null;
  createdByUserId: string | null;
  bookedBy: string | null;
  /** r1_date en ISO. */
  r1Date: string | null;
  origin: string | null;
  /** outbound_channel (email, linkedin, cold_call, multichannel), rempli quand Source = Outbound. */
  outboundChannel: string | null;
  saleType: string | null;
  /** hs_object_source_label (CRM_UI, INTEGRATION, IMPORT...). */
  objectSource: string | null;
  createdAt: string | null;
  /** Les 5 premiers contacts associés. */
  contacts: NewDealContact[];
  contactCount: number;
  company: { id: string; name: string | null } | null;
}

type BatchRead = { results?: { id: string; properties: Record<string, string | null> }[] };
type AssocBatch = {
  results?: { from: { id: string | number }; to?: { toObjectId: string | number; associationTypes?: { category?: string; typeId?: number }[] }[] }[];
};

function toIso(v: string | null | undefined): string | null {
  if (!v) return null;
  const n = /^\d+$/.test(v) ? Number(v) : Date.parse(v);
  return Number.isFinite(n) ? new Date(n).toISOString() : null;
}

/** Lecture groupée par paquets de 100 (au-delà, l'API batch répond 400). */
async function batchRead(objectType: "deals" | "contacts" | "companies", ids: string[], properties: string[]): Promise<BatchRead["results"]> {
  const unique = [...new Set(ids)];
  const out: NonNullable<BatchRead["results"]> = [];
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    const res = await hubspotFetch<BatchRead>(`/crm/v3/objects/${objectType}/batch/read`, "POST", { inputs: chunk.map((id) => ({ id })), properties });
    out.push(...(res.results ?? []));
  }
  return out;
}

async function batchAssociations(to: "contacts" | "companies", dealIds: string[]): Promise<Map<string, { id: string; primary: boolean }[]>> {
  const out = new Map<string, { id: string; primary: boolean }[]>();
  for (let i = 0; i < dealIds.length; i += 100) {
    const chunk = dealIds.slice(i, i + 100);
    const res = await hubspotFetch<AssocBatch>(`/crm/v4/associations/deals/${to}/batch/read`, "POST", { inputs: chunk.map((id) => ({ id })) });
    for (const r of res.results ?? []) {
      out.set(
        String(r.from.id),
        (r.to ?? []).map((t) => ({ id: String(t.toObjectId), primary: (t.associationTypes ?? []).some((a) => a.typeId === PRIMARY_COMPANY_TYPE) })),
      );
    }
  }
  return out;
}

/** Cartes lues dans HubSpot ; une carte supprimée entre-temps est absente du résultat. */
export async function readNewDeals(ids: string[]): Promise<Map<string, NewDeal>> {
  const out = new Map<string, NewDeal>();
  const deals = (await batchRead("deals", ids, DEAL_PROPS)) ?? [];
  const found = deals.map((d) => String(d.id));
  if (!found.length) return out;

  const [contactsOf, companiesOf] = await Promise.all([batchAssociations("contacts", found), batchAssociations("companies", found)]);
  const pickCompany = (list: { id: string; primary: boolean }[] | undefined) => (list ?? []).find((c) => c.primary)?.id ?? list?.[0]?.id ?? null;
  const contactIds = [...contactsOf.values()].flatMap((list) => list.slice(0, MAX_CONTACTS).map((c) => c.id));
  const companyIds = found.map((id) => pickCompany(companiesOf.get(id))).filter((id): id is string => !!id);
  const [contacts, companies] = await Promise.all([
    contactIds.length ? batchRead("contacts", contactIds, ["email", "firstname", "lastname", "jobtitle"]) : Promise.resolve([]),
    companyIds.length ? batchRead("companies", companyIds, ["name"]) : Promise.resolve([]),
  ]);
  const contactById = new Map(
    (contacts ?? []).map((c) => {
      const p = c.properties;
      const name = [p.firstname, p.lastname].filter(Boolean).join(" ").trim();
      return [String(c.id), { id: String(c.id), name: name || null, title: p.jobtitle?.trim() || null, email: p.email?.trim().toLowerCase() || null }] as const;
    }),
  );
  const companyById = new Map((companies ?? []).map((c) => [String(c.id), c.properties.name?.trim() || null] as const));

  for (const d of deals) {
    const id = String(d.id);
    const p = d.properties;
    const assoc = contactsOf.get(id) ?? [];
    const companyId = pickCompany(companiesOf.get(id));
    out.set(id, {
      id,
      name: p.dealname?.trim() ?? "",
      pipeline: p.pipeline ?? "",
      stage: p.dealstage ?? "",
      ownerId: p.hubspot_owner_id || null,
      createdByUserId: p.hs_created_by_user_id || null,
      bookedBy: p.booked_by || null,
      r1Date: toIso(p.r1_date),
      origin: p.origin || null,
      outboundChannel: p.outbound_channel || null,
      saleType: p.sale_type || null,
      objectSource: p.hs_object_source_label || null,
      createdAt: toIso(p.createdate),
      contacts: assoc
        .slice(0, MAX_CONTACTS)
        .map((a) => contactById.get(a.id) ?? { id: a.id, name: null, title: null, email: null }),
      contactCount: assoc.length,
      company: companyId ? { id: companyId, name: companyById.get(companyId) ?? null } : null,
    });
  }
  return out;
}

// ── Annuaire des owners ─────────────────────────────────────────────────────

export interface OwnerEntry {
  ownerId: string;
  userId: string | null;
  name: string;
  email: string | null;
}

export interface OwnersDirectory {
  byOwner: Map<string, OwnerEntry>;
  byUser: Map<string, OwnerEntry>;
}

let ownersCache: { at: number; dir: OwnersDirectory } | null = null;

/** Owners actifs et archivés, par owner ID et par user ID. Cache 10 min. */
export async function ownersDirectory(): Promise<OwnersDirectory> {
  if (ownersCache && Date.now() - ownersCache.at < 600_000) return ownersCache.dir;
  type OwnersPage = {
    results?: { id: string | number; userId?: string | number | null; email?: string | null; firstName?: string | null; lastName?: string | null }[];
    paging?: { next?: { after?: string } };
  };
  const all: OwnerEntry[] = [];
  for (const archived of [false, true]) {
    let after: string | undefined;
    for (let page = 0; page < 5; page++) {
      const res = await hubspotFetch<OwnersPage>(`/crm/v3/owners?limit=500${archived ? "&archived=true" : ""}${after ? `&after=${encodeURIComponent(after)}` : ""}`);
      for (const o of res.results ?? []) {
        const name = `${o.firstName ?? ""} ${o.lastName ?? ""}`.trim() || o.email || String(o.id);
        all.push({ ownerId: String(o.id), userId: o.userId != null ? String(o.userId) : null, name, email: o.email?.toLowerCase() ?? null });
      }
      after = res.paging?.next?.after;
      if (!after) break;
    }
  }
  const dir: OwnersDirectory = { byOwner: new Map(), byUser: new Map() };
  for (const o of all) {
    if (!dir.byOwner.has(o.ownerId)) dir.byOwner.set(o.ownerId, o);
    if (o.userId && !dir.byUser.has(o.userId)) dir.byUser.set(o.userId, o);
  }
  ownersCache = { at: Date.now(), dir };
  return dir;
}

export interface HubspotUserLabel {
  name: string | null;
  email: string | null;
  /** Compte de service d'une app (connecteur) : le user pour qui elle agit. */
  actingForUserId: string | null;
}

const userLabels = new Map<string, { at: number; label: HubspotUserLabel }>();

/**
 * User HubSpot absent de l'annuaire des owners (API users). Un connecteur crée
 * les cartes sous un compte de service ("App 16228553 (HubSpot connector for
 * Claude)" / "for User 38868478 (Gaelle Lillaz)") : la personne et l'app sont
 * reprises du libellé. Cache 10 min.
 */
export async function hubspotUserLabel(userId: string): Promise<HubspotUserLabel> {
  const cached = userLabels.get(userId);
  if (cached && Date.now() - cached.at < 600_000) return cached.label;
  let label: HubspotUserLabel = { name: null, email: null, actingForUserId: null };
  try {
    const u = await hubspotFetch<{ email?: string | null; firstName?: string | null; lastName?: string | null }>(`/settings/v3/users/${encodeURIComponent(userId)}`);
    const email = u.email?.trim().toLowerCase() || null;
    if (email && /appserviceaccount/i.test(email)) {
      const forUser = (u.lastName ?? "").match(/for User (\d+) \(([^)]+)\)/i);
      const appName = (u.firstName ?? "").match(/\(([^)]+)\)/)?.[1] ?? "an app";
      label = { name: forUser ? `${forUser[2]} (via ${appName})` : appName, email: null, actingForUserId: forUser?.[1] ?? null };
    } else {
      label = { name: [u.firstName, u.lastName].filter(Boolean).join(" ").trim() || email, email, actingForUserId: null };
    }
  } catch {
    // scope absent ou user supprimé : "a HubSpot user"
  }
  userLabels.set(userId, { at: Date.now(), label });
  return label;
}

import { NextRequest, NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

const LIST_COLUMNS =
  "id, claap_recording_id, user_id, recorder_email, hubspot_deal_id, hubspot_company_id, meeting_title, meeting_started_at, meeting_type, meeting_kind, audience, status, score_global, slack_sent_at, created_at, error_message, participants, deal_snapshot, company_snapshot";

// Compte d'un meeting = société de la carte rattachée (HubSpot fait foi), sinon
// la société trouvée par le domaine des participants (company_snapshot).
const FACET_COLUMNS =
  "deal_company_id:deal_snapshot->company->>id, deal_company_name:deal_snapshot->company->>name, hubspot_company_id, company_name:company_snapshot->>name";

type Filters = {
  owner: string | null;
  deal: string | null;
  from: string | null;
  to: string | null;
  company: string | null;
  userId: string;
  email: string;
  /** Repli pendant la fenêtre où la migration internal_emails n'est pas appliquée. */
  legacyOwner: boolean;
};

// Le type du builder Supabase est volontairement générique ici : les deux
// requêtes (liste et facette) partagent exactement les mêmes filtres.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function applyFilters(query: any, f: Filters, opts: { withCompany: boolean }) {
  let q = query.neq("meeting_type", "internal").neq("status", "skipped");
  if (f.owner !== "all") {
    // "My meetings" = meetings I'm involved in, not just the ones I recorded:
    //  - user_id: I recorded the meeting (legacy behavior)
    //  - recorder_email: same, for rows whose user_id was never resolved
    //  - internal_emails: I attended the meeting (same routing as the Slack DM)
    //  - deal_snapshot owner_email: I own the HubSpot deal (also DM'd)
    if (f.legacyOwner || !f.email) {
      q = q.eq("user_id", f.userId);
    } else {
      q = q.or(
        [
          `user_id.eq.${f.userId}`,
          `recorder_email.ilike.${f.email}`,
          `internal_emails.cs.{"${f.email}"}`,
          `deal_snapshot->>owner_email.ilike.${f.email}`,
        ].join(","),
      );
    }
  }
  if (f.deal) q = q.eq("hubspot_deal_id", f.deal);
  if (opts.withCompany && f.company) {
    q = q.or(`deal_snapshot->company->>id.eq.${f.company},hubspot_company_id.eq.${f.company}`);
  }
  // Date filter on meeting_started_at only: rows with NULL started_at are
  // naturally excluded when a date filter is set, which is fine.
  if (f.from) q = q.gte("meeting_started_at", f.from);
  if (f.to) q = q.lte("meeting_started_at", f.to.length === 10 ? `${f.to}T23:59:59.999Z` : f.to);
  return q;
}

type FacetRow = { deal_company_id: string | null; deal_company_name: string | null; hubspot_company_id: string | null; company_name: string | null };

export async function GET(req: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const { searchParams } = req.nextUrl;
  const companyParam = searchParams.get("company");
  const filters: Filters = {
    owner: searchParams.get("owner"), // "all" = admin sees everyone
    deal: searchParams.get("deal"), // filter by hubspot_deal_id
    from: searchParams.get("from"), // ISO date (inclusive)
    to: searchParams.get("to"), // ISO date (inclusive)
    company: companyParam && /^\d+$/.test(companyParam) ? companyParam : null, // HubSpot company id
    userId: user.id,
    email: (user.email ?? "").toLowerCase().trim(),
    legacyOwner: false,
  };

  const { data: userRow } = await db.from("users").select("is_admin").eq("id", user.id).single();
  const isAdmin = !!userRow?.is_admin;

  // Facette "Company" : tous les comptes des meetings visibles avec les mêmes
  // filtres, sauf le filtre Company lui-même (sinon la liste ne proposerait
  // plus que le compte choisi). Paginée : Supabase plafonne à 1000 lignes.
  const facetRows = async (f: Filters): Promise<{ data: FacetRow[]; error: { message: string } | null }> => {
    const out: FacetRow[] = [];
    for (let from = 0; from < 10_000; from += 1000) {
      const { data, error } = await applyFilters(db.from("sales_coach_analyses").select(FACET_COLUMNS), f, { withCompany: false })
        .order("id", { ascending: true })
        .range(from, from + 999);
      if (error) return { data: out, error };
      out.push(...((data ?? []) as FacetRow[]));
      if ((data ?? []).length < 1000) break;
    }
    return { data: out, error: null };
  };

  const run = (f: Filters) =>
    Promise.all([
      applyFilters(db.from("sales_coach_analyses").select(LIST_COLUMNS), f, { withCompany: true })
        .order("meeting_started_at", { ascending: false, nullsFirst: false })
        .order("created_at", { ascending: false })
        .limit(200),
      facetRows(f),
    ]);

  let [list, facet] = await run(filters);

  // Safety net for the deploy window where the internal_emails migration
  // isn't applied yet: fall back to the legacy recorder-only filter instead
  // of 500ing the whole list.
  if (list.error && list.error.message.includes("internal_emails") && filters.owner !== "all") {
    console.warn("[sales-coach/list] internal_emails column missing — falling back to user_id filter. Apply supabase/migrations/sales_coach_internal_emails.sql");
    [list, facet] = await run({ ...filters, legacyOwner: true });
  }

  if (list.error) return NextResponse.json({ error: list.error.message, analyses: [], companies: [], isAdmin }, { status: 500 });

  const companies = new Map<string, { id: string; name: string; count: number }>();
  if (facet.error) console.warn("[sales-coach/list] company facet failed:", facet.error.message);
  for (const r of facet.data) {
    const id = r.deal_company_id || r.hubspot_company_id;
    if (!id) continue;
    const name = (r.deal_company_id ? r.deal_company_name : r.company_name) || `Company ${id}`;
    const cur = companies.get(id);
    if (cur) cur.count++;
    else companies.set(id, { id, name, count: 1 });
  }

  // Derive a lightweight `primary_contact` from deal_snapshot so legacy rows
  // (participants still NULL) still display a name + company on list cards,
  // and the meeting's `account` (same rule as the facet). Then drop the heavy
  // snapshot payloads from the response.
  type Contact = { firstname?: string; lastname?: string; email?: string };
  type Row = Record<string, unknown> & {
    hubspot_company_id?: string | null;
    deal_snapshot?: { contacts?: Contact[]; company?: { id?: string; name?: string | null } | null } | null;
    company_snapshot?: { id?: string; name?: string | null } | null;
  };
  const projected = (list.data ?? []).map((row: unknown) => {
    const r = row as Row;
    const firstContact = r.deal_snapshot?.contacts?.[0];
    const primary_contact = firstContact
      ? {
          name: `${firstContact.firstname ?? ""} ${firstContact.lastname ?? ""}`.trim() || (firstContact.email ?? ""),
          email: firstContact.email ?? "",
        }
      : null;
    const dealCompany = r.deal_snapshot?.company;
    const account = dealCompany?.id
      ? { id: String(dealCompany.id), name: dealCompany.name ?? null }
      : r.company_snapshot?.id
        ? { id: String(r.company_snapshot.id), name: r.company_snapshot.name ?? null }
        : null;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { deal_snapshot: _ds, company_snapshot: _cs, ...rest } = r;
    return { ...rest, primary_contact, account };
  });

  return NextResponse.json({
    analyses: projected,
    isAdmin,
    companies: [...companies.values()].sort((a, b) => a.name.localeCompare(b.name)),
  });
}

// Outil CoachelloAI / Agents : les meetings annoncés dans #1y-new-meetings et
// ce que CoachelloHQ en a fait, plus les cartes créées à la main dans HubSpot
// qu'il a annoncées (bonne pratique du 30/11). Mêmes sources que le flux
// (tables meeting_announcements et hubspot_deal_posts, lib/meetings/*).

import type Anthropic from "@anthropic-ai/sdk";
import { db } from "@/lib/db";
import { hubspotDealUrl } from "@/lib/hubspot/urls";
import { dealOriginLabel } from "@/lib/leads/origin";
import { listDealPosts, type DealPostRow } from "@/lib/meetings/new-cards/store";
import type { AnnouncementRow } from "@/lib/meetings/types";
import type { ToolModule } from "./types";
import { viewer } from "./viewer";

const STATUS_LABELS: Record<string, string> = {
  received: "being read",
  analyzing: "being read",
  ignored: "not a meeting announcement",
  proposed: "card proposed, waiting for a check mark",
  awaiting_info: "check mark given, a field is missing",
  creating: "card being created",
  created: "card created",
  linked: "meeting linked to an open card (or to the card created by hand in HubSpot afterwards)",
  skipped: "skipped (no card)",
  expired: "expired without an answer",
  failed: "creation failed",
  duplicate: "already announced",
  cancelled: "announcement deleted",
  existing_card: "an open card already exists on the company (bot silent), or the bot asked whether the meeting belongs to it",
};

const CARD_SKIP_LABELS: Record<string, string> = {
  deleted: "card deleted before the post",
  not_prospection: "not in the Prospection pipeline",
  not_r1_scheduled: "created in another stage than R1 scheduled (e.g. Scoping): not announced, the loop is still closed (announcement, lead, call task, Claap recordings)",
  created_by_coachellohq: "created by CoachelloHQ from #1y (the thread already says it)",
  not_created_by_a_person: "created by a workflow, an integration or an import",
  bulk: "part of a bulk creation (not posted)",
  setting_off: "posts were off",
};

const defs: Anthropic.Tool[] = [
  {
    name: "get_meeting_announcements",
    description:
      "Nouveaux meetings et nouvelles cartes depuis le 30/11/2026. Bonne pratique : le commercial crée la carte lui-même dans HubSpot (Prospection / R1 scheduled, avec contact, société, R1 date, owner, Source, Sale type) ; CoachelloHQ annonce dans Slack #1y-new-meetings chaque nouvelle carte créée en Prospection / R1 scheduled (créateur, champs, champs manquants) ; une carte créée dans une autre étape (Scoping...) n'est pas annoncée depuis le 11/12/2026 (skip_reason not_r1_scheduled) mais ferme quand même la boucle. Deux listes : (1) hubspot_cards = cartes créées à la main dans HubSpot reçues par le webhook : créateur, date, owner, contact, société, date du R1, Source, Sale type, champs manquants signalés, posté ou non et pourquoi (skip_reason), annonce #1y close, lead inbound relié, tâche d'appel close ; (2) announcements = messages postés par les commerciaux dans #1y et ce que le bot en a fait : il ne répond que si aucune carte n'existe (rappel de la créer + proposition, ✅ pour qu'il la crée) ou s'il doute ; il se tait si une carte est ouverte, pour un meeting partenaire ou client, pour un doublon ou du bavardage. Champs : date du post, auteur, owner, contact (nom, poste, email et sa provenance), société, date du meeting, Source, type de vente, statut (proposed = rappel + proposition en attente, awaiting_info = il manque un champ, created = carte créée par le bot, linked = carte ouverte ou créée ensuite à la main, existing_card = carte de la société ou question du bot, skipped, expired, ignored = pas une annonce ou meeting non commercial, duplicate, failed, cancelled), carte HubSpot, ce qui manque. Sources : tables CoachelloHQ hubspot_deal_posts et meeting_announcements, PAS HubSpot (pour l'étape actuelle d'une carte, utilise get_deals). Ne couvre pas les cartes créées avant le 30/11 ni hors pipeline Prospection. Les tests sont exclus par défaut. Un non-admin ne voit que ses annonces et les cartes qu'il a créées ou dont il est l'owner.",
    input_schema: {
      type: "object" as const,
      properties: {
        days: { type: "number", description: "Fenêtre en jours sur la date du post (défaut 30, max 120)." },
        status: { type: "string", description: "Ne garder qu'un statut (ex. proposed, awaiting_info, created)." },
        include_tests: { type: "boolean", description: "Inclure les annonces du mode test et les cartes TEST / DEMO (défaut false)." },
      },
      required: [],
    },
  },
];

const handlers: ToolModule["handlers"] = {
  get_meeting_announcements: async (input, ctx) => {
    ctx.onProgress("Reading meeting announcements...");
    const v = await viewer(ctx);
    const days = Math.min(120, Math.max(1, Math.round(Number(input.days) || 30)));
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    let q = db.from("meeting_announcements").select("*").gte("created_at", since).order("created_at", { ascending: false }).limit(200);
    if (input.include_tests !== true) q = q.eq("mode", "live");
    if (typeof input.status === "string" && input.status.trim()) q = q.eq("status", input.status.trim());
    const { data, error } = await q;
    if (error) {
      return JSON.stringify({
        error: `meeting announcements unreadable: ${error.message}`,
        hint: "Table missing? Migration supabase/migrations/meeting_announcements.sql not applied. Do not report zero announcements.",
      });
    }
    let rows = (data ?? []) as AnnouncementRow[];
    if (!v.isAdmin) rows = rows.filter((r) => r.posted_by_user_id === ctx.userId || r.owner_user_id === ctx.userId);

    const { data: users } = await db.from("users").select("id, name, slack_user_id, hubspot_owner_id");
    const userRows = (users ?? []) as { id: string; name: string | null; slack_user_id: string | null; hubspot_owner_id: string | null }[];
    const bySlack = new Map(userRows.filter((u) => u.slack_user_id).map((u) => [u.slack_user_id as string, u.name]));
    const byOwner = new Map(userRows.filter((u) => u.hubspot_owner_id).map((u) => [u.hubspot_owner_id as string, u.name]));

    // Cartes créées à la main dans HubSpot (webhook deal.creation). Table absente : signalé, pas "zéro carte".
    let cards: DealPostRow[] = [];
    let cardsError: string | null = null;
    try {
      cards = await listDealPosts(since);
      if (input.include_tests !== true) cards = cards.filter((c) => !c.is_test);
      if (!v.isAdmin) cards = cards.filter((c) => !!ctx.userOwnerId && (c.created_by_owner_id === ctx.userOwnerId || c.owner_id === ctx.userOwnerId));
    } catch (e) {
      cardsError = `${e instanceof Error ? e.message : String(e)} (migration supabase/migrations/hubspot_deal_posts.sql applied?)`;
    }

    const counts: Record<string, number> = {};
    for (const r of rows) counts[r.status] = (counts[r.status] ?? 0) + 1;

    return JSON.stringify({
      period: { from: since.slice(0, 10), days, timezone: "Europe/Paris" },
      hubspot_cards: cardsError
        ? { error: `cards created in HubSpot unreadable: ${cardsError}. Do not report zero cards.` }
        : cards.slice(0, 80).map((c) => ({
            created_at: c.created_at,
            card: { id: c.deal_id, name: c.deal_name, url: hubspotDealUrl(c.deal_id) },
            created_by: c.created_by_name,
            owner: c.owner_id ? byOwner.get(c.owner_id) ?? c.owner_id : null,
            r1_date: c.r1_date,
            source: c.origin ? dealOriginLabel(c.origin) : null,
            sale_type: c.sale_type,
            contact_emails: c.contact_emails,
            status: c.status,
            not_posted_because: c.skip_reason ? CARD_SKIP_LABELS[c.skip_reason] ?? c.skip_reason : null,
            posted_to: c.posted_ts ? (c.mode === "on" && !c.is_test ? "#1y-new-meetings" : "test DM (preview)") : null,
            missing_fields: c.missing,
            closed_announcement: !!c.announcement_id,
            inbound_lead_linked: !!c.lead_id,
            call_task_completed: c.task_completed,
            test_card: c.is_test,
            error: c.error,
          })),
      counts,
      announcements: rows.slice(0, 80).map((r) => {
        const p = r.proposal;
        return {
          posted_at: new Date(Number(r.slack_ts) * 1000).toISOString(),
          posted_by: bySlack.get(r.posted_by_slack_id ?? "") ?? r.posted_by_slack_id,
          post_link: r.slack_permalink,
          excerpt: (r.text ?? "").slice(0, 300),
          status: r.status,
          status_label: STATUS_LABELS[r.status] ?? r.status,
          test: r.mode === "test",
          ...(p
            ? {
                contact: p.contacts[0] ? { name: p.contacts[0].name, title: p.contacts[0].title, email: p.contacts[0].email, email_from: p.contacts[0].emailSource } : null,
                other_attendees: p.contacts.slice(1).map((c) => c.name ?? c.email),
                company: p.company.name,
                meeting_date: p.meetingDate,
                meeting_time: p.meetingTime,
                owner: p.owner?.name ?? null,
                source: p.origin ? dealOriginLabel(p.origin) : null,
                source_detail: p.sourceDetail,
                offer: p.offerTypes,
                sale_type: p.saleType,
                from_inbound_lead: !!p.lead,
                proposed_action: p.action,
                open_card_found: p.existingCard?.name ?? null,
                missing: p.missing,
                warnings: p.warnings,
              }
            : {}),
          card: r.hubspot_deal_id ? { id: r.hubspot_deal_id, url: hubspotDealUrl(r.hubspot_deal_id), via: r.deal_link_origin } : null,
          decided_at: r.decided_at,
          reminder_sent: !!r.reminder_sent_at,
          thread_notes: r.notes,
          error: r.error,
        };
      }),
      truncated: Math.max(0, rows.length - 80),
    });
  },
};

export const meetingAnnouncementsTools: ToolModule = { defs, handlers };

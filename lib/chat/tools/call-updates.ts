/**
 * get_call_updates : ce que CoachelloHQ a écrit dans HubSpot après chaque call
 * (lib/sales-coach/call-publish.ts, colonne sales_coach_analyses.hubspot_publish) :
 * champs remplis avec la phrase exacte du prospect, valeurs gardées car saisies
 * par une personne, note postée ou raison de son absence. Rien n'est recalculé.
 *
 * Accès (règle commune de lib/chat/tools/viewer.ts) : un admin voit tout ; un
 * non-admin ne voit que les calls dont il est propriétaire ou participant.
 * Sources agents : "hubspot" et "claap".
 */

import type Anthropic from "@anthropic-ai/sdk";
import { db } from "@/lib/db";
import { loadCutoverState } from "@/lib/hubspot/cutover";
import { hubspotDealUrl } from "@/lib/hubspot/urls";
import type { CallFacts } from "@/lib/sales-coach/call-facts";
import type { CallPublish } from "@/lib/sales-coach/call-publish";
import { TEST_RECORDING_PREFIX } from "@/lib/sales-coach/deal-match";
import { canEditAnalysis } from "@/lib/sales-coach/access";
import type { ToolModule } from "./types";
import { viewer } from "./viewer";

const MAX_CALLS = 100;

const defs: Anthropic.Tool[] = [
  {
    name: "get_call_updates",
    description:
      "Ce que CoachelloHQ a écrit tout seul sur les deals HubSpot après chaque call Claap analysé, du plus récent au plus ancien : champs remplis (Budget, Estimated budget, Authority, Champion, Need, Timeline, Need detailed, Target population, Number of coachees, Required languages, Tools, Geographic scope, Next step) avec la valeur d'avant et la phrase exacte du prospect qui la prouve ; valeurs NON remplacées (saisies ou vidées par une personne) avec ce que le prospect a dit dans le call ; note de récap postée dans les activités du deal, ou pourquoi il n'y en a pas ; prochaine étape convenue et ce que le call a changé. Calls de vente : champs et note, seulement quand la carte est sûre ou confirmée (✅). Calls clients : note seulement. Source : CoachelloHQ (analyses Sales Coach), PAS HubSpot : pour la valeur actuelle d'un champ, lis le deal dans HubSpot. Ne couvre pas : les calls d'avant le 03/12/2026, les meetings non enregistrés sur Claap, les cartes en attente d'un ✅ (get_pipeline_sync), ce que les commerciaux saisissent eux-mêmes, Amount et Close Date (jamais écrits). Un non-admin ne voit que ses calls.",
    input_schema: {
      type: "object" as const,
      properties: {
        deal_id: { type: "string", description: "Id HubSpot d'un deal pour ne voir que lui (optionnel)." },
        days: { type: "number", description: "Fenêtre en jours (défaut 14, max 180)." },
      },
      required: [],
    },
  },
];

interface Row {
  id: string;
  claap_recording_id: string | null;
  user_id: string | null;
  recorder_email: string | null;
  internal_emails: string[] | null;
  meeting_title: string | null;
  meeting_started_at: string | null;
  audience: string | null;
  deal_snapshot: { name?: string | null } | null;
  call_facts: CallFacts | null;
  hubspot_publish: CallPublish | null;
}

const handlers: ToolModule["handlers"] = {
  get_call_updates: async (input, ctx) => {
    const dealId = typeof input.deal_id === "string" ? input.deal_id.trim() : "";
    if (dealId && !/^\d+$/.test(dealId)) return JSON.stringify({ error: "deal_id doit être l'id HubSpot numérique du deal." });
    const days = Math.min(180, Math.max(1, Math.round(Number(input.days) || 14)));
    ctx.onProgress("Reading what calls wrote to HubSpot…");
    const v = await viewer(ctx);
    let q = db
      .from("sales_coach_analyses")
      .select("id, claap_recording_id, user_id, recorder_email, internal_emails, meeting_title, meeting_started_at, audience, deal_snapshot, call_facts, hubspot_publish")
      .not("hubspot_publish", "is", null)
      .gte("meeting_started_at", new Date(Date.now() - days * 864e5).toISOString())
      .order("meeting_started_at", { ascending: false })
      .limit(300);
    if (dealId) q = q.eq("hubspot_publish->>deal_id", dealId);
    const { data, error } = await q;
    if (error) return JSON.stringify({ error: `Mises à jour illisibles : ${error.message}` });
    const me = { id: ctx.userId, email: ctx.userEmail ?? "", is_admin: v.isAdmin };
    const rows = ((data ?? []) as unknown as Row[]).filter((r) => !(r.claap_recording_id ?? "").startsWith(TEST_RECORDING_PREFIX)).filter((r) => canEditAnalysis(me, r));
    const settings = await loadCutoverState().catch(() => null);
    return JSON.stringify({
      source: "CoachelloHQ (analyses Sales Coach), pas HubSpot",
      scope: v.isAdmin ? "all calls (admin)" : "your calls",
      days,
      settings: settings ? { fields: settings.values.call_fields_write, note: settings.values.call_note_write } : "unreadable",
      count: rows.length,
      calls: rows.slice(0, MAX_CALLS).map((r) => {
        const p = r.hubspot_publish as CallPublish;
        return {
          call: r.meeting_title,
          date: r.meeting_started_at,
          type: p.audience,
          deal_id: p.deal_id,
          deal: r.deal_snapshot?.name ?? null,
          link: hubspotDealUrl(p.deal_id),
          note: p.note,
          fields_updated: p.fields.map((f) => ({ field: f.label, value: f.display, previous: f.previous, prospect_said: f.quote })),
          not_replaced: p.kept.map((k) => ({ field: k.label, in_hubspot: k.current, in_this_call: k.display, prospect_said: k.quote, reason: k.reason })),
          ...(p.fields_refused ? { fields_refused: p.fields_refused } : {}),
          what_changed: r.call_facts?.changes ?? [],
          next_step: r.call_facts?.next_step?.value ?? null,
          ...(r.call_facts?.error ? { reading_error: r.call_facts.error } : {}),
        };
      }),
      ...(rows.length > MAX_CALLS ? { truncated: `${MAX_CALLS} calls les plus récents sur ${rows.length}.` } : {}),
    });
  },
};

export const callUpdatesTools: ToolModule = { defs, handlers };

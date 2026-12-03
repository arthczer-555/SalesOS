// Envoi de la pipeline review (choix des deals : lib/deals/pipeline-review.ts).
//
// Quand : le premier jour ouvré qui suit la lecture d'un lot de scoring (1er et
// 15 du mois), entre 9h et 11h à Paris (pipeline-review-scheduled). Jamais de
// rattrapage les jours suivants : allumer le réglage en milieu de quinzaine
// n'envoie pas une vieille revue.
//
// À qui : les users de la table `users` porteurs du rôle AE (`sales_roles`), en
// message privé, jamais dans un canal. Réglage `pipeline_review`
// (guide_defaults.hubspot_cutover) : off = rien, test = tout chez Arthur, on = au
// commercial. Aucune variable Netlify.
//
// L'IA n'écrit que la phrase d'action de chaque deal, en anglais, depuis le Next
// move du scoring ; deals, scores, points et manques viennent du code. Ses
// échéances ne sont pas reprises (9 sur 120 étaient déjà passées le 01/12). IA en
// échec : phrase de secours, le message part quand même.
//
// Idempotence : deal_ae_digest_log, clé (owner_id, run_date) réservée AVANT
// l'envoi. run_date = jour où le lot a été lu. En test, owner_id = "test:<id>" :
// un essai ne bloque jamais le vrai envoi.

import { db } from "@/lib/db";
import { anthropicClient } from "@/lib/anthropic-client";
import { DEFAULT_SCORE_MODEL } from "@/lib/deal-scoring";
import { logUsage } from "@/lib/log-usage";
import { noExtendedThinking, textOf } from "@/lib/models/compat";
import { NO_EM_DASH_RULE_EN, stripEmDashes } from "@/lib/no-em-dash";
import { dmRecipient, findArthurFallbackRecipient, lookupSlackIdByEmail } from "@/lib/slack/lookup";
import { loadScoringBatch, type ScoringBatchState } from "./score-batch";
import {
  loadPipelineReviews,
  QUIET_DAYS,
  reviewItemCount,
  type CloseItem,
  type FragileItem,
  type PipelineReview,
  type QuietItem,
  type ReviewDeal,
} from "./pipeline-review";

export type PipelineReviewMode = "test" | "on";

// ─── Quand ──────────────────────────────────────────────────────────────────

const TZ = "Europe/Paris";
const SEND_FROM_HOUR = 9;
const SEND_UNTIL_HOUR = 11;

function parisParts(d: Date): { day: string; hour: number; weekend: boolean } {
  const day = d.toLocaleDateString("sv-SE", { timeZone: TZ });
  const hour = Number(d.toLocaleString("en-GB", { timeZone: TZ, hour: "2-digit", hour12: false }));
  const weekday = d.toLocaleDateString("en-US", { timeZone: TZ, weekday: "short" });
  return { day, hour, weekend: weekday === "Sat" || weekday === "Sun" };
}

/** Jour d'envoi (Paris) d'un lot lu à `processedAt` : le jour même s'il est ouvré et qu'il n'est pas encore 9h, sinon le jour ouvré suivant. */
export function reviewDueDay(processedAt: Date): string {
  const start = parisParts(processedAt);
  if (!start.weekend && start.hour < SEND_FROM_HOUR) return start.day;
  // Midi UTC : à l'abri des changements d'heure.
  let t = Date.parse(`${start.day}T12:00:00Z`);
  for (;;) {
    t += 864e5;
    const p = parisParts(new Date(t));
    if (!p.weekend) return p.day;
  }
}

/** Le lot dont la revue doit partir maintenant (sa date de lecture, clé d'idempotence), ou null. */
export function dueRunDate(batch: ScoringBatchState | null, now: Date): string | null {
  if (!batch || batch.status !== "done" || !batch.processedAt || !batch.summary || batch.summary.scored === 0) return null;
  const p = parisParts(now);
  if (p.hour < SEND_FROM_HOUR || p.hour >= SEND_UNTIL_HOUR) return null;
  const processed = new Date(batch.processedAt);
  if (reviewDueDay(processed) !== p.day) return null;
  return batch.processedAt.slice(0, 10);
}

export async function pendingReviewRunDate(now = new Date()): Promise<string | null> {
  return dueRunDate(await loadScoringBatch(), now);
}

// ─── À qui ──────────────────────────────────────────────────────────────────

export interface ReviewRecipient { ownerId: string; name: string; firstName: string; email: string | null; slackUserId: string | null }

/** Users porteurs du rôle AE et reliés à un owner HubSpot. */
export async function listReviewRecipients(): Promise<ReviewRecipient[]> {
  const { data, error } = await db.from("users").select("name, email, hubspot_owner_id, slack_user_id, sales_roles").not("hubspot_owner_id", "is", null);
  if (error) throw new Error(`users: ${error.message}`);
  return ((data ?? []) as { name: string | null; email: string | null; hubspot_owner_id: string; slack_user_id: string | null; sales_roles: unknown }[])
    .filter((u) => Array.isArray(u.sales_roles) && u.sales_roles.includes("ae"))
    .map((u) => {
      const name = (u.name ?? u.email ?? u.hubspot_owner_id).replace(/\s+/g, " ").trim();
      return { ownerId: u.hubspot_owner_id, name, firstName: name.split(" ")[0], email: u.email, slackUserId: u.slack_user_id };
    });
}

// ─── Phrase d'action (IA) ───────────────────────────────────────────────────

const DAY_LABEL = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: TZ });

function fallbackAction(kind: "fragile" | "close" | "quiet", item: FragileItem | CloseItem | QuietItem): string {
  if (kind === "quiet") return "Relaunch the contact, or close the deal";
  if (kind === "close") {
    const step = (item as CloseItem).step;
    return step ? `Get the ${step.label} confirmed by the prospect` : "Review the deal and confirm the missing criteria";
  }
  const missing = (item as FragileItem).missing;
  return missing.length ? `Get the ${missing.join(" and the ")} confirmed by the prospect` : "Review the deal and confirm the weak criteria";
}

type Item = { kind: "fragile" | "close" | "quiet"; deal: ReviewDeal; fallback: string; facts: string };

function itemsOf(r: PipelineReview): Item[] {
  return [
    ...r.fragile.items.map((i): Item => ({ kind: "fragile", deal: i.deal, fallback: fallbackAction("fragile", i), facts: `In the Sales pipeline, weak score. To confirm: ${i.missing.join(", ") || "the weak criteria"}.` })),
    ...r.close.items.map((i): Item => ({ kind: "close", deal: i.deal, fallback: fallbackAction("close", i), facts: `${i.pointsMissing} points short of ${i.target}. To confirm: ${i.step?.label ?? "the weak criteria"}.` })),
    ...r.quiet.items.map((i): Item => ({ kind: "quiet", deal: i.deal, fallback: fallbackAction("quiet", i), facts: `No contact for ${i.days} days. Relaunch or close.` })),
  ];
}

async function modelPreference(): Promise<string> {
  try {
    const { data } = await db.from("guide_defaults").select("content").eq("key", "model_preferences").maybeSingle();
    const parsed = data?.content ? (JSON.parse(data.content as string) as Record<string, string>) : null;
    return parsed?.deals_score || DEFAULT_SCORE_MODEL;
  } catch {
    return DEFAULT_SCORE_MODEL;
  }
}

// Une date écrite par l'IA peut être déjà passée : la phrase est refusée, comme
// une phrase trop longue pour être lue d'un coup d'oeil.
const MAX_ACTION_WORDS = 14;
const DATE_RE =
  /\b(january|february|march|april|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec|(?:mon|tues|wednes|thurs|fri|satur|sun)day|today|tomorrow|yesterday|week|weeks|month|months|quarter|year[- ]end|eoy|deadline)\b|\b(?:in|by|before|until|early|mid|late) may\b|\b\d{1,2}[/.]\d{1,2}\b|\b\d{1,2}(?:st|nd|rd|th)\b/i;

export function cleanAction(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const t = stripEmDashes(raw).replace(/\s+/g, " ").replace(/[.\s]+$/, "").trim();
  if (!t || t.split(" ").length > MAX_ACTION_WORDS || DATE_RE.test(t)) return null;
  return t;
}

const ACTION_SYSTEM = `You write one short action per deal for a sales rep's Slack pipeline review.

Rules:
- Plain English only, even when the input is in French. Simple words, easy to read at a glance.
- One action per deal: one imperative sentence ("Ask Marie if ..."), at most ${MAX_ACTION_WORDS - 2} words, ONE thing to do, no final period.
- Name the contact person when the next move names one. Never invent a person, an amount or a fact.
- "To confirm": the action is about getting exactly that from the prospect.
- "Relaunch or close": "Ask <person> if the project is still on" or close to it.
- NEVER any date, day, week, month, deadline or delay, even if the input has one. No deal name, no score, no points.
- ${NO_EM_DASH_RULE_EN}

Return ONLY raw JSON: { "<deal id>": "<action>", ... } with every id of the input.`;

/**
 * Une phrase par deal (clé : id du deal). Deux passages : les phrases refusées
 * par cleanAction sont redemandées une fois. Ne lève jamais : phrase de secours
 * si l'IA échoue ou reste hors format.
 */
export async function writeActions(review: PipelineReview, model: string): Promise<Map<string, string>> {
  const items = itemsOf(review);
  const out = new Map(items.map((i) => [i.deal.id, i.fallback]));
  let todo = items;
  for (let attempt = 0; attempt < 2 && todo.length; attempt++) {
    const lines = todo.map((i) => {
      const nm = i.deal.nextMove;
      return [`id ${i.deal.id}: ${i.deal.name} (${i.deal.stageLabel})`, `  Situation: ${i.facts}`, nm ? `  Next move from the last scoring: ${nm.action}` : ""].filter(Boolean).join("\n");
    });
    const retry = attempt > 0 ? "\n\nYour previous sentences for these deals were refused: too long, or they mentioned a date or a delay." : "";
    try {
      const message = await anthropicClient().messages.create({
        model,
        max_tokens: 1200,
        system: ACTION_SYSTEM,
        messages: [{ role: "user", content: `Deals:\n${lines.join("\n")}${retry}` }],
        ...noExtendedThinking(model),
      });
      logUsage(null, model, message.usage.input_tokens, message.usage.output_tokens, "deals_pipeline_review");
      const match = textOf(message.content).match(/\{[\s\S]*\}/);
      const ai = match ? (JSON.parse(match[0]) as Record<string, unknown>) : {};
      const refused: Item[] = [];
      for (const i of todo) {
        const action = cleanAction(ai[i.deal.id]);
        if (action) out.set(i.deal.id, action);
        else refused.push(i);
      }
      todo = refused;
    } catch (e) {
      console.error("[pipeline-review] actions not written by the AI:", e instanceof Error ? e.message : e);
    }
  }
  return out;
}

// ─── Rendu Slack ────────────────────────────────────────────────────────────

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function money(amount: number): string {
  return amount >= 1000 ? `€${Math.round(amount / 1000)}k` : `€${Math.round(amount)}`;
}

/** Libellé court d'une étape Sales ("Negotiation / Decision-Maker Involvement" -> "Negotiation"). */
const shortStage = (label: string) => label.split(/\s*[/&]\s*/)[0].trim();

export function renderReview(args: { review: PipelineReview; actions: Map<string, string>; now: Date; appUrl: string }): string {
  const { review: r, actions, now, appUrl } = args;
  const link = (d: ReviewDeal) => `*<${appUrl}/deals?dealId=${d.id}|${esc(d.name)}>*`;
  const action = (d: ReviewDeal) => esc(actions.get(d.id) ?? "");
  const more = (n: number) => (n > 0 ? [`_+ ${n} more on the Deals page_`] : []);

  const columns = [
    r.prospection.r1 ? `${r.prospection.r1} R1 scheduled` : null,
    r.prospection.scoping ? `${r.prospection.scoping} scoping` : null,
    r.prospection.high ? `${r.prospection.high} high` : null,
    r.prospection.medium ? `${r.prospection.medium} medium` : null,
    r.prospection.low ? `${r.prospection.low} low` : null,
  ].filter(Boolean);
  const salesAmount = r.sales.amount > 0 ? `, ${money(r.sales.amount)}${r.sales.withoutAmount ? ` (${r.sales.withoutAmount} without an amount)` : ""}` : "";

  const lines: string[] = [
    `:bar_chart: *Your pipeline review · ${DAY_LABEL(now)}*`,
    ``,
    `*Prospection:* ${plural(r.prospection.total, "deal")}${columns.length ? ` (${columns.join(", ")})` : ""}`,
    `*Sales:* ${plural(r.sales.total, "deal")}${salesAmount}`,
  ];
  if (r.changes) {
    const since = DAY_LABEL(new Date(`${r.changes.since}T12:00:00Z`));
    lines.push(`*Since ${since}:* ${r.changes.up || r.changes.down ? `${plural(r.changes.up, "score")} went up a level, ${r.changes.down} went down` : "no score changed level"}`);
  }
  if (r.biggestGap) lines.push(`*Biggest gap:* ${r.biggestGap.label} unknown on ${r.biggestGap.missing} of ${r.biggestGap.total} deals past R1`);
  if (r.notScored.length) lines.push(`*Not scored yet (not enough information):* ${r.notScored.slice(0, 5).map(esc).join(", ")}${r.notScored.length > 5 ? ` +${r.notScored.length - 5}` : ""}`);

  if (r.fragile.items.length) {
    lines.push(``, `:moneybag: *In Sales, but not solid yet*`);
    for (const i of r.fragile.items) {
      lines.push(`• ${link(i.deal)} · ${esc(shortStage(i.deal.stageLabel))} · ${i.deal.score}/100`);
      if (i.missing.length) lines.push(`    Missing: ${i.missing.join(", ")}`);
      lines.push(`    → ${action(i.deal)}`);
    }
    lines.push(...more(r.fragile.more));
  }
  if (r.close.items.length) {
    lines.push(``, `:arrow_up: *Close to the next column*`);
    for (const i of r.close.items) {
      lines.push(`• ${link(i.deal)} · ${i.deal.score}/100, ${plural(i.pointsMissing, "point")} from ${i.target}`);
      if (i.blockedBy) lines.push(`    Blocked by: ${i.blockedBy}`);
      lines.push(`    → ${action(i.deal)}${i.step ? ` (${i.step.label}: +${i.step.gain})` : ""}`);
    }
    lines.push(...more(r.close.more));
  }
  if (r.quiet.items.length) {
    lines.push(``, `:snowflake: *No contact for ${QUIET_DAYS}+ days: relaunch or close*`);
    for (const i of r.quiet.items) {
      lines.push(`• ${link(i.deal)} · ${i.days} days`);
      lines.push(`    → ${action(i.deal)}`);
    }
    lines.push(...more(r.quiet.more));
  }
  lines.push(``, `<${appUrl}/deals|Open my deals →>`);
  return lines.join("\n");
}

// ─── Envoi ──────────────────────────────────────────────────────────────────

export interface PipelineReviewResult {
  mode: PipelineReviewMode;
  runDate: string;
  sent: string[];
  alreadySent: string[];
  nothingToReview: string[];
  noSlack: string[];
  errors: { name: string; error: string }[];
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function sendPipelineReviews(opts: { mode: PipelineReviewMode; runDate: string; now?: Date; appUrl?: string }): Promise<PipelineReviewResult> {
  const { mode, runDate } = opts;
  const now = opts.now ?? new Date();
  const appUrl = opts.appUrl || process.env.NEXT_PUBLIC_APP_URL || process.env.URL || "";
  const result: PipelineReviewResult = { mode, runDate, sent: [], alreadySent: [], nothingToReview: [], noSlack: [], errors: [] };

  const arthur = await findArthurFallbackRecipient();
  if (mode === "test" && !arthur) throw new Error("test recipient (Arthur) not found on Slack");

  try {
    const recipients = await listReviewRecipients();
    const [reviews, model] = await Promise.all([
      loadPipelineReviews({ ownerIds: recipients.map((r) => r.ownerId), runDate, now }),
      modelPreference(),
    ]);

    for (const to of recipients) {
      const review = reviews.get(to.ownerId);
      if (!review || reviewItemCount(review) === 0) {
        result.nothingToReview.push(to.name);
        continue;
      }
      const ownerKey = mode === "test" ? `test:${to.ownerId}` : to.ownerId;
      let claimed = false;
      try {
        let memberId = mode === "test" ? arthur!.memberId : to.slackUserId;
        if (!memberId && to.email) memberId = await lookupSlackIdByEmail(to.email);
        if (!memberId) {
          result.noSlack.push(to.name);
          continue;
        }
        // Réservation avant l'envoi : 23505 = déjà envoyé (ou en cours) pour ce lot.
        const { error: claimErr } = await db
          .from("deal_ae_digest_log")
          .insert({ owner_id: ownerKey, run_date: runDate, deal_count: reviewItemCount(review), recipient: to.email ?? to.name });
        if (claimErr) {
          if (claimErr.code === "23505") {
            result.alreadySent.push(to.name);
            continue;
          }
          throw new Error(`deal_ae_digest_log: ${claimErr.message}`);
        }
        claimed = true;

        const actions = await writeActions(review, model);
        let text = renderReview({ review, actions, now, appUrl });
        if (mode === "test") text = `:test_tube: *Test* · would go to ${esc(to.name)}\n\n${text}`;
        const posted = await dmRecipient(memberId, text);
        claimed = false; // parti : on ne libère plus la réservation
        result.sent.push(to.name);
        await db.from("deal_ae_digest_log").update({ slack_ts: posted.ts, slack_channel: posted.channelId }).eq("owner_id", ownerKey).eq("run_date", runDate).then(() => null, () => null);
      } catch (e) {
        result.errors.push({ name: to.name, error: errMsg(e) });
        console.error(`[pipeline-review] ${to.name}:`, errMsg(e));
        // Rien n'est parti : on libère la réservation pour le passage suivant.
        if (claimed) await db.from("deal_ae_digest_log").delete().eq("owner_id", ownerKey).eq("run_date", runDate).then(() => null, () => null);
      }
    }
  } catch (e) {
    result.errors.push({ name: "all", error: errMsg(e) });
    console.error("[pipeline-review] failed:", errMsg(e));
  }

  // L'ancien digest a échoué un mois sans que personne ne le voie : tout échec est signalé à Arthur.
  if (arthur && (result.errors.length || result.noSlack.length)) {
    const rows = [
      ...result.errors.map((x) => `• ${x.name === "all" ? "Nobody received it" : x.name}: ${x.error}`),
      ...result.noSlack.map((n) => `• ${n}: no Slack account found`),
    ];
    await dmRecipient(arthur.memberId, `:warning: *Pipeline review not sent to everyone*\n${rows.map(esc).join("\n")}`).catch(() => null);
  }
  return result;
}

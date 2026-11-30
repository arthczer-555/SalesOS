import { NextRequest, NextResponse } from "next/server";
import { verifySlackSignature } from "@/lib/slack/verify";
import { getUserInfo, publishHomeView } from "@/lib/slack/api";
import { buildHomeView } from "@/lib/slack/home-view";
import { isThreadTracked } from "@/lib/slack/chat-thread";
import { postMessage } from "@/lib/slack/api";
import { findConfirmationByMessage, parseConfirmationAnswer } from "@/lib/slack/confirmations";
import { loadCutoverState } from "@/lib/hubspot/cutover";
import { ingestMeetingEvent, type MeetingSlackEvent } from "@/lib/meetings/ingest";
import { ingestLeadEvent } from "@/lib/leads/slack-flow/ingest";

export const dynamic = "force-dynamic";

/**
 * Endpoint Slack Events API pour CoachelloHQ / CoachelloAI.
 *
 * Reçoit tous les events que l'app souscrit côté api.slack.com :
 *  - `url_verification` : challenge initial pour valider l'URL.
 *  - `app_home_opened`  : publie la vue Home Tab personnalisée.
 *  - `app_mention`      : @CoachelloAI dans un canal → déclenche CoachelloAI.
 *  - `message.im`       : DM direct au bot → déclenche CoachelloAI.
 *  - `message.channels` dans #1y-new-meetings, réactions ✅ / ❌ sur le bot,
 *    réponses dans le fil d'une annonce → flux "New meetings"
 *    (lib/meetings/ingest.ts, création des cartes depuis le 30/11).
 *  - `message.groups` dans #1a-new-incoming-leads (canal privé), ❌ sur la
 *    proposition du bot, réponses dans son fil → validation des leads dans le
 *    fil (lib/leads/slack-flow/ingest.ts, Quentin tague l'owner).
 *
 * Contraintes Slack :
 *  - ACK 200 en moins de 3s sinon retry automatique.
 *  - Signature HMAC-SHA256 vérifiée avec SLACK_SIGNING_SECRET.
 *  - Le body doit être lu BRUT (req.text()) pour que la signature matche.
 *
 * Pour les events lourds (DMs/mentions → boucle agentic 30s-2min), on ACK
 * immédiatement et on délègue à la Background Function Netlify
 * `slack-chat-background`. Elle poste un placeholder dans Slack et fait du
 * chat.update progressif au fur et à mesure que les tools sont appelés.
 */
export async function POST(req: NextRequest) {
  const rawBody = await req.text();

  if (!verifySlackSignature({
    rawBody,
    timestamp: req.headers.get("x-slack-request-timestamp"),
    signature: req.headers.get("x-slack-signature"),
  })) {
    console.warn("[slack/events] signature invalide");
    return new NextResponse("invalid signature", { status: 401 });
  }

  let payload: SlackEventPayload;
  try {
    payload = JSON.parse(rawBody) as SlackEventPayload;
  } catch {
    return new NextResponse("invalid json", { status: 400 });
  }

  // ── Réponse à une demande de confirmation (✅ / ❌), bascule HubSpot ─────
  // Traitée avant tout le reste, retries compris : la demande n'est exécutée
  // qu'une fois (passage pending -> received atomique), donc un retry Slack
  // ne fait que rattraper une première livraison perdue.
  if (payload.type === "event_callback" && payload.event) {
    try {
      const handled = await handleConfirmationEvent(req, payload.event);
      if (handled) return NextResponse.json({ ok: true });
    } catch (e) {
      console.error("[slack/events] confirmation handler error:", e);
    }
  }

  // ── Flux #1y-new-meetings (annonces, ✅ / ❌, fil) ────────────────────────
  // Avant l'abandon des rejeux : l'enregistrement est idempotent (clé du
  // message, event_id), un rejeu ne fait que relancer le traitement de fond.
  if (payload.type === "event_callback" && payload.event) {
    try {
      const handled = await ingestMeetingEvent(payload.event_id, payload.event as MeetingSlackEvent, (id) => dispatchBackground(req, "meeting-announcement-background", id));
      if (handled) return NextResponse.json({ ok: true });
    } catch (e) {
      console.error("[slack/events] meetings handler error:", e);
    }
  }

  // ── Validation des leads dans le fil de #1a (même principe) ──────────────
  if (payload.type === "event_callback" && payload.event) {
    try {
      const handled = await ingestLeadEvent(payload.event_id, payload.event as MeetingSlackEvent, (id) => dispatchBackground(req, "lead-proposal-background", id));
      if (handled) return NextResponse.json({ ok: true });
    } catch (e) {
      console.error("[slack/events] lead proposals handler error:", e);
    }
  }

  // Slack retry automatiquement si pas de 200 en <3s. Sans dedup, chaque retry
  // redéclenche la bg function et l'utilisateur reçoit le même message N fois.
  // On ACK 200 immédiatement sur les retries, le 1er call a déjà été dispatché.
  if (req.headers.get("x-slack-retry-num")) {
    return NextResponse.json({ ok: true });
  }

  if (payload.type === "url_verification") {
    return NextResponse.json({ challenge: payload.challenge });
  }

  if (payload.type === "event_callback" && payload.event) {
    const event = payload.event;

    try {
      if (event.type === "app_home_opened" && event.tab === "home") {
        await handleAppHomeOpened(event);
        return NextResponse.json({ ok: true });
      }

      // ── DM directe au bot ────────────────────────────────────────────────
      if (event.type === "message" && event.channel_type === "im") {
        if (event.bot_id || event.subtype === "bot_message") {
          // Skip nos propres messages (sinon boucle infinie)
          return NextResponse.json({ ok: true });
        }
        await dispatchToBackground(req, {
          channel: event.channel!,
          threadTs: event.thread_ts ?? "",
          slackUserId: event.user!,
          text: event.text ?? "",
          teamId: payload.team_id,
        });
        return NextResponse.json({ ok: true });
      }

      // ── @mention du bot dans un canal ────────────────────────────────────
      if (event.type === "app_mention") {
        const cleaned = stripBotMention(event.text ?? "");
        // Mention seule sans texte (ex: on tague juste le bot) → rien à traiter.
        if (!cleaned) return NextResponse.json({ ok: true });
        await dispatchToBackground(req, {
          channel: event.channel!,
          // Toujours répondre en thread sur les mentions pour pas polluer le canal
          threadTs: event.thread_ts ?? event.ts ?? "",
          slackUserId: event.user!,
          text: cleaned,
          teamId: payload.team_id,
        });
        return NextResponse.json({ ok: true });
      }

      // ── Réponse dans un thread où le bot a déjà été mentionné ────────────
      // On reçoit TOUS les messages des canaux où le bot est membre, mais on
      // ne réagit QUE si c'est une réponse dans un thread déjà tracké en DB
      // (sinon on spammerait tous les canaux à chaque message).
      if (event.type === "message" && (event.channel_type === "channel" || event.channel_type === "group")) {
        if (event.bot_id || event.subtype === "bot_message" || event.subtype === "message_changed" || event.subtype === "message_deleted") {
          return NextResponse.json({ ok: true });
        }
        if (!event.thread_ts || !event.channel || !event.user) {
          return NextResponse.json({ ok: true });
        }
        const tracked = await isThreadTracked({
          channel: event.channel,
          threadTs: event.thread_ts,
        });
        if (!tracked) return NextResponse.json({ ok: true });

        const cleaned = stripBotMention(event.text ?? "");
        // Message qui ne contient que des mentions (ex: on tague un collègue
        // pour l'inviter dans le fil) → texte vide après nettoyage. Le bot ne
        // doit pas répondre, sinon on envoie un message user vide à l'API
        // ("user messages must have non-empty content").
        if (!cleaned) return NextResponse.json({ ok: true });
        await dispatchToBackground(req, {
          channel: event.channel,
          threadTs: event.thread_ts,
          slackUserId: event.user,
          text: cleaned,
          teamId: payload.team_id,
        });
        return NextResponse.json({ ok: true });
      }
    } catch (e) {
      console.error("[slack/events] handler error:", e);
      // ACK 200 quand même pour éviter le retry storm.
      return NextResponse.json({ ok: true });
    }
  }

  return NextResponse.json({ ok: true });
}


// ── Confirmations Slack (✅ / ❌) ──────────────────────────────────────────────

/**
 * Réaction ✅ / ❌ sur un message de demande, ou réponse dans son fil. Renvoie
 * true si l'événement concernait une demande (il ne part alors jamais chez
 * CoachelloAI). Le traitement (lectures / écritures HubSpot) part dans la
 * Background Function slack-confirm-background.
 */
async function handleConfirmationEvent(req: NextRequest, event: SlackEvent): Promise<boolean> {
  // Réaction posée sur un message du bot en DM.
  if (event.type === "reaction_added") {
    const item = event.item;
    if (!item || item.type !== "message" || !item.channel?.startsWith("D") || !item.ts || !event.user) return false;
    const answer = parseConfirmationAnswer(event.reaction);
    if (!answer) return false;
    const row = await findConfirmationByMessage(item.channel, item.ts);
    if (!row) return false;
    const settings = await loadCutoverState().catch(() => null);
    if (settings?.values.slack_confirm_reaction !== "on") return true;
    await dispatchConfirmation(req, { channel: item.channel, ts: item.ts, answer, slackUserId: event.user });
    return true;
  }

  // Réponse dans le fil d'une demande, en DM.
  if (event.type === "message" && event.channel_type === "im" && event.thread_ts && event.channel) {
    if (event.bot_id || event.subtype) return false;
    const row = await findConfirmationByMessage(event.channel, event.thread_ts);
    if (!row) return false;
    const answer = parseConfirmationAnswer(event.text);
    if (answer && event.user) {
      await dispatchConfirmation(req, { channel: event.channel, ts: event.thread_ts, answer, slackUserId: event.user });
    } else if (!req.headers.get("x-slack-retry-num")) {
      await postMessage({
        channel: event.channel,
        thread_ts: event.thread_ts,
        text: "Add a ✅ (confirm) or ❌ (not this deal) reaction on the message above, or reply with ✅ / ❌.",
      }).catch(() => null);
    }
    return true;
  }
  return false;
}

async function dispatchConfirmation(
  req: NextRequest,
  payload: { channel: string; ts: string; answer: "yes" | "no"; slackUserId: string },
) {
  const isNetlifyEnv = !!(process.env.NETLIFY || process.env.URL || process.env.DEPLOY_URL);
  if (!isNetlifyEnv || process.env.NODE_ENV === "development") {
    const { processCardConfirmation } = await import("@/lib/sales-coach/card-flow");
    await processCardConfirmation(payload);
    return;
  }
  const internalSecret = process.env.INTERNAL_SECRET;
  if (!internalSecret) {
    console.error("[slack/events] INTERNAL_SECRET manquant (confirmation non traitée)");
    return;
  }
  try {
    await fetch(`${req.nextUrl.origin}/.netlify/functions/slack-confirm-background`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-internal-secret": internalSecret },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(2000),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!msg.includes("aborted") && !msg.includes("timeout")) console.error("[slack/events] confirmation dispatch failed:", msg);
  }
}

/**
 * Traitement de fond d'une annonce #1y ou d'une proposition de lead #1a. En
 * local, exécuté sur place ; sur Netlify, envoyé à la Background Function
 * (délai court : Slack attend sa réponse en moins de 3 s).
 */
async function dispatchBackground(req: NextRequest, fn: "meeting-announcement-background" | "lead-proposal-background", id: string) {
  const isNetlifyEnv = !!(process.env.NETLIFY || process.env.URL || process.env.DEPLOY_URL);
  if (!isNetlifyEnv || process.env.NODE_ENV === "development") {
    if (fn === "lead-proposal-background") {
      const { processLeadProposal } = await import("@/lib/leads/slack-flow/process");
      await processLeadProposal(id);
    } else {
      const { processAnnouncement } = await import("@/lib/meetings/process");
      await processAnnouncement(id);
    }
    return;
  }
  const internalSecret = process.env.INTERNAL_SECRET;
  if (!internalSecret) {
    console.error(`[slack/events] INTERNAL_SECRET manquant (${fn} non traité)`);
    return;
  }
  try {
    await fetch(`${req.nextUrl.origin}/.netlify/functions/${fn}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-internal-secret": internalSecret },
      body: JSON.stringify({ id }),
      signal: AbortSignal.timeout(2000),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!msg.includes("aborted") && !msg.includes("timeout")) console.error(`[slack/events] ${fn} dispatch failed:`, msg);
  }
}

// ── Handlers ─────────────────────────────────────────────────────────────────

async function handleAppHomeOpened(event: SlackEvent) {
  const userId = event.user;
  if (!userId) return;

  let userName: string | null = null;
  try {
    const info = await getUserInfo(userId);
    userName = info.profile?.display_name || info.profile?.real_name || info.real_name || null;
    if (userName) userName = userName.split(" ")[0];
  } catch (e) {
    console.warn("[slack/events] users.info failed:", e);
  }

  await publishHomeView({
    user_id: userId,
    view: buildHomeView({ userName }),
  });
}

/**
 * Déclenche la Background Function Netlify qui gère l'agentic loop.
 * En dev (NETLIFY non set), exécute en inline (sans timeout strict du
 * Next dev server). En prod, fire-and-forget POST avec timeout court
 * pour qu'on ACK Slack en <3s.
 */
async function dispatchToBackground(
  req: NextRequest,
  payload: {
    channel: string;
    threadTs: string;
    slackUserId: string;
    text: string;
    teamId?: string;
  },
) {
  const internalSecret = process.env.INTERNAL_SECRET;
  if (!internalSecret) {
    console.error("[slack/events] INTERNAL_SECRET manquant");
    return;
  }

  const triggerUrl = `${req.nextUrl.origin}/.netlify/functions/slack-chat-background`;
  try {
    await fetch(triggerUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-internal-secret": internalSecret,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(2000),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!msg.includes("aborted") && !msg.includes("timeout")) {
      console.error("[slack/events] bg dispatch failed:", msg);
    }
    // Le timeout volontaire est normal — la bg fn continue en arrière-plan.
  }
}

/**
 * Retire le `<@U12345>` du texte d'une @mention pour passer à Claude le
 * contenu utile sans bruit. Slack envoie `<@UXXXX> ta question` quand on
 * mentionne le bot.
 */
function stripBotMention(text: string): string {
  return text.replace(/<@U[A-Z0-9]+>\s*/g, "").trim();
}

// ── Types ────────────────────────────────────────────────────────────────────

type SlackEvent = {
  type: string;
  user?: string;
  channel?: string;
  channel_type?: string;
  tab?: string;
  text?: string;
  ts?: string;
  thread_ts?: string;
  bot_id?: string;
  subtype?: string;
  event_ts?: string;
  // reaction_added
  reaction?: string;
  item?: { type?: string; channel?: string; ts?: string };
  item_user?: string;
  // message_changed / message_deleted, fichiers, messages transférés
  message?: Record<string, unknown>;
  deleted_ts?: string;
  files?: Record<string, unknown>[];
  attachments?: Record<string, unknown>[];
};

type SlackEventPayload =
  | { type: "url_verification"; challenge: string }
  | {
      type: "event_callback";
      event: SlackEvent;
      event_id?: string;
      team_id?: string;
      api_app_id?: string;
    };

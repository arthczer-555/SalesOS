import type Anthropic from "@anthropic-ai/sdk";
import { verifyAnalysisQuotes } from "./analysis-check";
import { extractCallFacts, loadSpeakerContext, type CallFacts } from "./call-facts";
import { externalSpoke, parseTurns, type SpeakerContext } from "./call-facts-check";
import { renderMeetingFacts, wrapPriorContext } from "./meeting-context";
import { publishClientCall, updatedFieldLabels } from "./call-publish";
import { runCardFlowAfterAnalysis } from "./card-flow";
import { db } from "../db";
import { logUsage } from "../log-usage";
import { sendSalesCoachSlack } from "./slack";
import {
  fetchDealContext,
  renderDealContextForPrompt,
  resolveDealFromParticipants,
  resolveCompanyFromParticipants,
  type CompanyMatchSnapshot,
} from "../hubspot";
import { getClaapRecording, fetchTranscriptSegments, pickTranscriptJsonUrl, extractInternalEmails, extractTitleSearchHint } from "../claap";
import { computeTalkRatio, computeTalkRatioFromText, type TalkRatio } from "./talk-ratio";
import {
  SALES_COACH_SYSTEM_PROMPT,
  salesCoachTool,
  CLIENT_SALES_COACH_SYSTEM_PROMPT,
  clientSalesCoachTool,
  analysisFromToolInput,
  computeGlobalScore,
  isClientAnalysisShapeValid,
  isProspectAnalysisShapeValid,
  repairAnalysis,
  type SalesCoachAnalysis,
  type ClientSalesCoachAnalysis,
  type AnySalesCoachAnalysis,
} from "../guides/sales-coach";
import {
  generateMeetingRecap,
  resolveAudience,
  sendMeetingRecapSlack,
  type Audience,
  type MeetingRecap,
  type RecapDealScore,
} from "./meeting-recap";
import {
  MAX_LANG_ATTEMPTS,
  collectProse,
  detectOutputLang,
  findLangMismatch,
  outputLangDirective,
  outputLangName,
  outputLangRetryReminder,
  type OutputLang,
} from "./language";
import { DEFAULT_SCORE_MODEL, SCORE_MODEL, scoreOneDeal } from "../deal-scoring";
import { isBantComponents, scoreBand } from "@/lib/deals/bant";
import { getModelPreference } from "@/lib/models/get-model-preference";
import { anthropicClient } from "@/lib/anthropic-client";
import { withForcedTool } from "@/lib/models/compat";

// Sonnet depuis le 04/12/2026 : relecture de 9 analyses Haiku 4.5 contre leur
// transcript, 3 erreurs graves et 6 mineures (faits inventés, mauvaise
// attribution, faiblesses fausses). Surchargeable par model_preferences.sales_coach.
const DEFAULT_ANALYZE_MODEL = "claude-sonnet-5-5";
// Sortie prospect volumineuse (6 axes + 6 MEDDIC + BOSCHE + listes) : 8000
// tokens la coupaient avant les dernières listes (faiblesses, risques, moments).
const COACHING_MAX_TOKENS = 16_000;
const MAX_TRANSCRIPT_CHARS_FOR_CLAUDE = 150_000;
// En dessous de ce seuil, le transcript est trop court pour produire une analyse
// utile (ex. un meeting de 2 répliques). On passe l'analyse en "skipped" plutôt
// que de la faire échouer ou de lancer Claude sur du vide.
const MIN_TRANSCRIPT_CHARS = 1000;

type PriorAnalysisRow = {
  id: string;
  meeting_title: string | null;
  meeting_started_at: string | null;
  score_global: number | null;
  meeting_kind: string | null;
  analysis: { summary?: string; bosche?: { trigger_identified?: string | null } } | null;
};

function renderPriorAnalyses(rows: PriorAnalysisRow[]): string {
  if (rows.length === 0) return "Aucun meeting Claap précédent analysé sur ce deal.";
  const lines = [`## Historique Sales Coach sur ce deal (${rows.length})`];
  for (const r of rows) {
    const date = r.meeting_started_at ? new Date(r.meeting_started_at).toLocaleDateString("fr-FR") : "?";
    const score = r.score_global != null ? `${r.score_global}/10` : "?";
    const kind = r.meeting_kind ?? "?";
    const trigger = r.analysis?.bosche?.trigger_identified;
    const summary = r.analysis?.summary?.slice(0, 200) ?? "";
    lines.push(`- [${date}] ${r.meeting_title ?? "?"} (${kind}, ${score}${trigger ? `, trigger: ${trigger}` : ""})`);
    if (summary) lines.push(`  Résumé : ${summary}`);
  }
  return lines.join("\n");
}

/** Noms des Coachello présents (table users), pour le bloc "Faits du meeting". Ne lève jamais. */
async function loadInternalNames(emails: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!emails.length) return out;
  const { data } = await db.from("users").select("name, email").in("email", emails);
  for (const u of (data ?? []) as { name: string | null; email: string | null }[]) {
    if (u.email && u.name?.trim()) out.set(u.email.toLowerCase(), u.name.trim());
  }
  return out;
}

/** Citations et moments clés vérifiés contre la transcription (lib/sales-coach/analysis-check.ts). */
export function checkQuotes<T extends AnySalesCoachAnalysis>(id: string, analysis: T, transcript: string): T {
  const { analysis: checked, stats } = verifyAnalysisQuotes(analysis, transcript);
  if (stats) {
    console.log(
      `[sales-coach/analyze/${id}] quotes: evidence ${stats.evidence_checked - stats.evidence_cleared}/${stats.evidence_checked} exact, key moments ${stats.moments_checked - stats.moments_removed}/${stats.moments_checked} kept`,
    );
  }
  return checked;
}

/**
 * Appel coaching (prospect ou client) avec trois garde-fous, retentés ensemble
 * jusqu'à MAX_LANG_ATTEMPTS fois avant de passer l'analyse en erreur :
 *  - sortie coupée (stop_reason max_tokens) : les dernières listes manquent ;
 *  - forme : axes/meddic/bosche nommés (Haiku 4.5 les renvoyait parfois en
 *    string éclatée caractère par caractère) et listes de synthèse remplies ;
 *  - langue : toute la prose doit être dans `outputLang` (voir language.ts).
 * Le streaming garde la connexion TCP active pendant la génération.
 */
export async function generateCoachingAnalysis<T extends AnySalesCoachAnalysis>(args: {
  id: string;
  userId: string | null;
  model: string;
  system: string;
  tool: Anthropic.Tool;
  prompt: string;
  outputLang: OutputLang;
  isShapeValid: (analysis: T) => boolean;
  usageTag: string;
  label: "prospect" | "client";
}): Promise<T> {
  const client = anthropicClient({ timeout: 600_000 });
  let retryReminder = "";
  let lastFailure: "shape" | "lang" | "truncated" = "shape";
  for (let attempt = 1; attempt <= MAX_LANG_ATTEMPTS; attempt++) {
    const msg = await client.messages.stream(withForcedTool({
      model: args.model,
      max_tokens: COACHING_MAX_TOKENS,
      system: args.system,
      messages: [{ role: "user", content: args.prompt + retryReminder }],
      tools: [args.tool],
    }, args.tool.name)).finalMessage();
    logUsage(args.userId, args.model, msg.usage.input_tokens, msg.usage.output_tokens, args.usageTag);
    if (msg.stop_reason === "max_tokens") {
      lastFailure = "truncated";
      console.warn(`[sales-coach/analyze/${args.id}] ${args.label} output truncated by ${args.model} (attempt ${attempt}/${MAX_LANG_ATTEMPTS}), retrying`);
      continue;
    }
    const tb = msg.content.find((b) => b.type === "tool_use");
    // tool_choice auto (Sonnet 5.5) : l'appel d'outil n'est pas garanti, on relance.
    if (!tb || !("input" in tb)) {
      lastFailure = "shape";
      console.warn(`[sales-coach/analyze/${args.id}] no ${args.label} tool call from ${args.model} (attempt ${attempt}/${MAX_LANG_ATTEMPTS}), retrying`);
      continue;
    }
    const repaired = repairAnalysis(analysisFromToolInput(tb.input) as T);
    if (!args.isShapeValid(repaired)) {
      lastFailure = "shape";
      console.warn(
        `[sales-coach/analyze/${args.id}] malformed ${args.label} shape from ${args.model} (attempt ${attempt}/${MAX_LANG_ATTEMPTS}), retrying`,
      );
      continue;
    }
    const wrongLang = findLangMismatch(collectProse(repaired), args.outputLang);
    if (!wrongLang) return repaired;
    lastFailure = "lang";
    console.warn(
      `[sales-coach/analyze/${args.id}] ${args.label} analysis not in ${args.outputLang} (attempt ${attempt}/${MAX_LANG_ATTEMPTS}): "${wrongLang.slice(0, 120)}"`,
    );
    retryReminder = `\n\n${outputLangRetryReminder(args.outputLang)}`;
  }
  throw new Error(
    lastFailure === "lang"
      ? `Sales coach analysis kept coming back in the wrong language (expected ${outputLangName(args.outputLang)}) after ${MAX_LANG_ATTEMPTS} attempts. Re-run the analysis.`
      : lastFailure === "truncated"
        ? `Sales coach ${args.label} output kept getting cut off by ${args.model} after ${MAX_LANG_ATTEMPTS} attempts. Re-run the analysis.`
        : `Sales coach ${args.label} output incomplete or malformed after ${MAX_LANG_ATTEMPTS} attempts (missing axes or empty strengths, weaknesses, priorities or key moments from ${args.model}). Re-run the analysis.`,
  );
}

export type RunAnalysisResult =
  | { ok: true; already: "done" | "analyzing" }
  | { ok: true; skipped: string }
  | { ok: true; scoreGlobal: number | null }
  | { ok: false; status: number; error: string };

/**
 * `silent` (04/12/2026) : analyse d'un vieux meeting rattaché tard (balayage
 * quotidien, corrections) ou relancée pour qualité. Ni debrief ni récap Slack,
 * et pas de parcours de la carte (ni passage en Scoping, ni demande de
 * confirmation ✅, ni score écrit : le rescoring régulier s'en charge). La note
 * d'un call client suit son réglage habituel.
 */
export async function runSalesCoachAnalysis(id: string, transcriptUrl: string, opts: { silent?: boolean } = {}): Promise<RunAnalysisResult> {
  const { data: row, error: rowErr } = await db
    .from("sales_coach_analyses")
    .select(
      "id, status, updated_at, user_id, meeting_title, meeting_started_at, hubspot_deal_id, hubspot_company_id, company_snapshot, claap_recording_id, recorder_email, internal_emails, participants",
    )
    .eq("id", id)
    .single();

  if (rowErr || !row) {
    if (rowErr) console.error(`[sales-coach/analyze/${id}] row select failed:`, rowErr.message);
    return { ok: false, status: 404, error: rowErr?.message ?? "Not found" };
  }
  if (row.status === "done") return { ok: true, already: "done" };
  if (row.status === "analyzing") {
    const ageMin = row.updated_at
      ? (Date.now() - new Date(row.updated_at).getTime()) / 60_000
      : Infinity;
    if (ageMin < 5) return { ok: true, already: "analyzing" };
  }

  await db
    .from("sales_coach_analyses")
    .update({ status: "analyzing", updated_at: new Date().toISOString() })
    .eq("id", id);

  try {
    if (!transcriptUrl) throw new Error("transcriptUrl missing");

    const txtRes = await fetch(transcriptUrl);
    if (!txtRes.ok) throw new Error(`Transcript fetch failed: ${txtRes.status}`);
    const rawText = await txtRes.text();
    const transcriptLength = rawText.trim().length;
    if (transcriptLength < MIN_TRANSCRIPT_CHARS) {
      const reason = `transcript_too_short_${transcriptLength}_chars`;
      console.log(
        `[sales-coach/analyze/${id}] transcript ${transcriptLength} chars (< ${MIN_TRANSCRIPT_CHARS}), skipping analysis`,
      );
      await db
        .from("sales_coach_analyses")
        .update({
          status: "skipped",
          error_message: reason,
          transcript_text: rawText,
          updated_at: new Date().toISOString(),
        })
        .eq("id", id);
      return { ok: true, skipped: reason };
    }

    const transcriptForClaude = rawText.length > MAX_TRANSCRIPT_CHARS_FOR_CLAUDE
      ? rawText.slice(0, MAX_TRANSCRIPT_CHARS_FOR_CLAUDE)
      : rawText;

    // Langue de sortie décidée UNE fois, ici, pour l'analyse ET le recap :
    // les deux appels la reçoivent imposée et leur sortie est vérifiée.
    const outputLang = detectOutputLang(rawText);
    console.log(`[sales-coach/analyze/${id}] output language=${outputLang}`);

    let analyzeModel = DEFAULT_ANALYZE_MODEL;
    let recapModel: string | undefined;
    const { data: globalModelEntry } = await db
      .from("guide_defaults")
      .select("content")
      .eq("key", "model_preferences")
      .single();
    try {
      if (globalModelEntry?.content) {
        const prefs = JSON.parse(globalModelEntry.content) as Record<string, string>;
        analyzeModel = prefs.sales_coach ?? analyzeModel;
        recapModel = prefs.meeting_recap;
      }
    } catch { /* keep defaults */ }

    let dealId = row.hubspot_deal_id as string | null;
    // Defensive guard: rows created before the webhook-side validation existed
    // can carry a non-numeric Claap id (e.g. "SxUuwn5YGyOrBigi") in
    // `hubspot_deal_id`. HubSpot will never return a snapshot for that, and the
    // `if (!dealId)` re-resolver below skips because dealId is truthy. Wipe it
    // here so the auto-resolver gets a fresh shot.
    if (dealId && !/^\d+$/.test(dealId)) {
      console.warn(
        `[sales-coach/analyze/${id}] stored hubspot_deal_id "${dealId}" is not numeric — clearing and re-resolving`,
      );
      await db.from("sales_coach_analyses").update({ hubspot_deal_id: null }).eq("id", id);
      dealId = null;
    }
    let companySnapshot = (row.company_snapshot as CompanyMatchSnapshot | null) ?? null;
    let talkRatio: TalkRatio | null = null;
    let internalEmailsNow = (row.internal_emails as string[] | null) ?? null;

    if (row.claap_recording_id && process.env.CLAAP_API_TOKEN) {
      try {
        const rec = await getClaapRecording(row.claap_recording_id);
        const participants = rec?.meeting?.participants ?? [];

        // Lazy backfill: rows created before the internal_emails column keep
        // getting filled whenever they're (re)analyzed, so the "My meetings"
        // attendee filter progressively covers legacy meetings too.
        if (row.recorder_email) {
          const internalEmails = extractInternalEmails(participants, row.recorder_email);
          if (internalEmails.length > 0) {
            internalEmailsNow = internalEmails;
            await db
              .from("sales_coach_analyses")
              .update({ internal_emails: internalEmails })
              .eq("id", id);
          }
        }

        if (!dealId && row.recorder_email) {
          const participantEmails = participants
            .map((p) => p.email)
            .filter((e): e is string => !!e);
          const titleHint = extractTitleSearchHint(row.meeting_title, row.recorder_email);
          const resolved = await resolveDealFromParticipants(
            participantEmails,
            row.recorder_email,
            titleHint,
            row.meeting_title,
          ).catch((e) => {
            console.warn(`[sales-coach/analyze/${id}] deal auto-resolve failed:`, e instanceof Error ? e.message : e);
            return null;
          });
          if (resolved) {
            dealId = resolved;
            await db.from("sales_coach_analyses").update({ hubspot_deal_id: resolved }).eq("id", id);
            console.log(`[sales-coach/analyze/${id}] auto-resolved deal ${resolved} from participants`);
          }
        }

        // Backfill company snapshot for rows created before the webhook started
        // persisting it, or whenever the webhook's lookup came up empty.
        if (!companySnapshot && row.recorder_email) {
          const participantEmails = participants
            .map((p) => p.email)
            .filter((e): e is string => !!e);
          const titleHint = extractTitleSearchHint(row.meeting_title, row.recorder_email);
          const resolvedCompany = await resolveCompanyFromParticipants(
            participantEmails,
            row.recorder_email,
            titleHint,
          ).catch((e) => {
            console.warn(`[sales-coach/analyze/${id}] company auto-resolve failed:`, e instanceof Error ? e.message : e);
            return null;
          });
          if (resolvedCompany) {
            companySnapshot = resolvedCompany;
            await db
              .from("sales_coach_analyses")
              .update({
                hubspot_company_id: resolvedCompany.id,
                company_snapshot: resolvedCompany,
              })
              .eq("id", id);
            console.log(
              `[sales-coach/analyze/${id}] auto-resolved company ${resolvedCompany.id} (${resolvedCompany.name ?? "?"}, lifecycle=${resolvedCompany.lifecyclestage ?? "?"})`,
            );
          }
        }

        const jsonUrl = rec ? pickTranscriptJsonUrl(rec) : null;
        if (jsonUrl) {
          const structured = await fetchTranscriptSegments(jsonUrl);
          if (structured) {
            const enrichedSpeakers = structured.speakers.map((sp) => {
              if (sp.email) return sp;
              const match = participants.find((p) => p.name && sp.name && p.name === sp.name);
              return match ? { ...sp, email: match.email, isRecorder: match.email === rec?.recorder?.email } : sp;
            });
            talkRatio = computeTalkRatio({
              segments: structured.segments,
              speakers: enrichedSpeakers,
              recorderEmail: row.recorder_email,
            });
          }
        }
      } catch (e) {
        console.warn(`[sales-coach/analyze/${id}] Claap enrichment failed:`, e instanceof Error ? e.message : e);
      }
    }

    const [dealSnapshot, priorAnalysesRes, dealScoreRes] = await Promise.allSettled([
      dealId ? fetchDealContext(dealId) : Promise.resolve(null),
      dealId
        ? db
            .from("sales_coach_analyses")
            .select("id, meeting_title, meeting_started_at, score_global, meeting_kind, analysis")
            .eq("hubspot_deal_id", dealId)
            .neq("id", id)
            .eq("status", "done")
            .order("meeting_started_at", { ascending: false, nullsFirst: false })
            .limit(10)
        : Promise.resolve({ data: [] as PriorAnalysisRow[] }),
      dealId
        ? db.from("deal_scores").select("score, reasoning, next_action").eq("deal_id", dealId).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);

    const snapshot = dealSnapshot.status === "fulfilled" ? dealSnapshot.value : null;
    const priorAnalyses = (priorAnalysesRes.status === "fulfilled" ? (priorAnalysesRes.value.data ?? []) : []) as PriorAnalysisRow[];
    const dealScore = dealScoreRes.status === "fulfilled"
      ? (dealScoreRes.value as { data: { score: unknown; reasoning?: string; next_action?: string } | null }).data
      : null;

    // Reattribute the row to the deal owner (= actual sales rep) instead of the
    // Claap recorder. The webhook initially sets user_id from recorder_email,
    // which can be a shared bot account or whoever scheduled the call. The
    // deal owner on HubSpot is the source of truth for "whose meeting is this"
    // — used by the "Mes meetings" filter on /sales-coach.
    if (snapshot?.owner_id) {
      const { data: ownerUser } = await db
        .from("users")
        .select("id")
        .eq("hubspot_owner_id", snapshot.owner_id)
        .maybeSingle();
      if (ownerUser?.id && ownerUser.id !== row.user_id) {
        await db.from("sales_coach_analyses").update({ user_id: ownerUser.id }).eq("id", id);
        console.log(`[sales-coach/analyze/${id}] reassigned user_id ${row.user_id ?? "null"} → ${ownerUser.id} (deal owner)`);
      }
    }

    const audience: Audience = resolveAudience(snapshot, companySnapshot?.lifecyclestage ?? null);
    console.log(
      `[sales-coach/analyze/${id}] audience=${audience} (dealId=${dealId ?? "none"}, closed_won=${snapshot?.is_closed_won === true}, pipeline="${snapshot?.pipeline_label ?? "?"}", stage="${snapshot?.stage_label ?? "?"}")`,
    );

    // Qui parle, temps de parole mesuré, date du meeting : bloc "Faits du
    // meeting" des prompts coaching et récap (lib/sales-coach/meeting-context.ts).
    const speakerInput = {
      recorderEmail: row.recorder_email as string | null,
      internalEmails: internalEmailsNow,
      participants: row.participants as { name?: string | null; email?: string | null }[] | null,
    };
    let speakerCtx: SpeakerContext | null = null;
    try {
      speakerCtx = await loadSpeakerContext(speakerInput);
    } catch (e) {
      console.warn(`[sales-coach/analyze/${id}] speakers not identified:`, e instanceof Error ? e.message : e);
    }
    if (speakerCtx) talkRatio = computeTalkRatioFromText(transcriptForClaude, speakerCtx) ?? talkRatio;
    const meetingFacts = renderMeetingFacts({
      meetingStartedAt: row.meeting_started_at,
      ctx: speakerCtx ?? { internalNames: [], internalEmails: [], externals: [] },
      participants: speakerInput.participants,
      recorderEmail: row.recorder_email,
      dealCompanyDomain: snapshot?.company?.domain ?? companySnapshot?.domain ?? null,
      talk: speakerCtx ? talkRatio : null,
      internalNamesByEmail: await loadInternalNames(speakerCtx?.internalEmails ?? []),
    });

    let dealScoreSummary: { total: number | null; reasoning: string | null; next_action: string | null } | null = null;
    // Score avant ce call : sert au delta du récap, seulement s'il est déjà BANT
    // (comparer un ancien score v1 à un BANT ne voudrait rien dire).
    let previousBantTotal: number | null = null;
    if (dealScore?.score) {
      const s = dealScore.score as { total?: number; components?: { key?: string }[] };
      dealScoreSummary = {
        total: s.total ?? null,
        reasoning: dealScore.reasoning ?? null,
        next_action: dealScore.next_action ?? null,
      };
      if (typeof s.total === "number" && isBantComponents(s.components)) previousBantTotal = s.total;
    }

    let analysis: AnySalesCoachAnalysis | null = null;
    let scoreGlobal: number | null = null;
    let recap: MeetingRecap | null = null;

    // Faits donnés par l'interlocuteur (champs HubSpot et note après le call),
    // lus en parallèle du coaching. Ne lève jamais. Client : pas de champ.
    const callFactsP: Promise<CallFacts> = extractCallFacts({
      transcript: transcriptForClaude,
      withFields: audience === "prospect",
      meetingTitle: row.meeting_title,
      meetingStartedAt: row.meeting_started_at,
      previousContext: audience === "prospect" ? renderPriorAnalyses(priorAnalyses) : "Compte client.",
      speakers: {
        recorderEmail: row.recorder_email,
        internalEmails: row.internal_emails as string[] | null,
        participants: row.participants as { name?: string | null; email?: string | null }[] | null,
      },
      userId: row.user_id,
      lang: outputLang,
    });

    if (audience === "prospect") {
      const scoreBlock = dealScoreSummary
        ? `\n## Score IA du deal : ${dealScoreSummary.total ?? "?"}/100${dealScoreSummary.reasoning ? `\nReasoning : ${dealScoreSummary.reasoning}` : ""}${dealScoreSummary.next_action ? `\nNext action suggérée : ${dealScoreSummary.next_action}` : ""}`
        : "";

      const coachingPrompt = [
        `## Meeting à analyser`,
        `- Titre : ${row.meeting_title ?? "?"}`,
        ``,
        meetingFacts,
        ``,
        wrapPriorContext([renderDealContextForPrompt(snapshot), scoreBlock.trim(), renderPriorAnalyses(priorAnalyses)].filter(Boolean).join("\n\n")),
        ``,
        `## Transcription`,
        transcriptForClaude,
        ``,
        outputLangDirective(outputLang),
      ].filter(Boolean).join("\n");

      const coachingP = generateCoachingAnalysis<SalesCoachAnalysis>({
        id,
        userId: row.user_id,
        model: analyzeModel,
        system: SALES_COACH_SYSTEM_PROMPT,
        tool: salesCoachTool,
        prompt: coachingPrompt,
        outputLang,
        isShapeValid: isProspectAnalysisShapeValid,
        usageTag: "sales_coach_analyze",
        label: "prospect",
      });

      // Le récap s'écrit avec le score stocké : le score de ce call est calculé
      // plus bas, une fois le meeting "done" (avant, le scoring ne le voit pas),
      // et affiché en tête du message Slack par sendMeetingRecapSlack.
      const recapP = generateMeetingRecap({
        transcript: transcriptForClaude,
        audience: "prospect",
        dealSnapshot: snapshot,
        dealScore: dealScoreSummary,
        priorAnalyses,
        meetingTitle: row.meeting_title,
        meetingStartedAt: row.meeting_started_at,
        userId: row.user_id,
        model: recapModel,
        outputLang,
        meetingFacts,
      });

      const [coachingResult, recapResult] = await Promise.all([coachingP, recapP]);
      analysis = checkQuotes(id, coachingResult, transcriptForClaude);
      scoreGlobal = computeGlobalScore(analysis);
      recap = recapResult.recap;
    } else {
      // Client — coaching CS + recap meeting en parallèle. Pas de re-score du
      // deal (un closed-won n'a pas besoin d'être re-scoré) et pas d'historique
      // d'analyses prospect injecté (les analyses passées sont prospect, sans
      // rapport avec le contexte CS du meeting client).
      const clientPrompt = [
        `## Meeting client à analyser`,
        `- Titre : ${row.meeting_title ?? "?"}`,
        ``,
        meetingFacts,
        ``,
        wrapPriorContext(renderDealContextForPrompt(snapshot)),
        ``,
        `## Transcription`,
        transcriptForClaude,
        ``,
        outputLangDirective(outputLang),
      ].filter(Boolean).join("\n");

      const coachingP = generateCoachingAnalysis<ClientSalesCoachAnalysis>({
        id,
        userId: row.user_id,
        model: analyzeModel,
        system: CLIENT_SALES_COACH_SYSTEM_PROMPT,
        tool: clientSalesCoachTool,
        prompt: clientPrompt,
        outputLang,
        isShapeValid: isClientAnalysisShapeValid,
        usageTag: "sales_coach_analyze_client",
        label: "client",
      });

      const recapP = generateMeetingRecap({
        transcript: transcriptForClaude,
        audience: "client",
        dealSnapshot: snapshot,
        dealScore: null,
        priorAnalyses: [],
        meetingTitle: row.meeting_title,
        meetingStartedAt: row.meeting_started_at,
        userId: row.user_id,
        model: recapModel,
        outputLang,
        meetingFacts,
      });

      const [coachingResult, recapResult] = await Promise.all([coachingP, recapP]);
      analysis = checkQuotes(id, coachingResult, transcriptForClaude);
      scoreGlobal = computeGlobalScore(analysis);
      recap = recapResult.recap;
    }

    const doneUpdate: Record<string, unknown> = {
      analysis,
      score_global: scoreGlobal,
      meeting_recap: recap,
      audience,
      transcript_text: rawText,
      deal_snapshot: snapshot,
      meeting_kind: analysis?.meeting_kind ?? null,
      talk_ratio: talkRatio,
      status: "done",
      error_message: null,
      updated_at: new Date().toISOString(),
    };
    // Un meeting rattaché à un deal n'est plus "interne" — on le force en
    // "external" pour qu'il sorte du filtre de la liste Coaching.
    if (dealId) doneUpdate.meeting_type = "external";
    const callFacts = await callFactsP;
    await db.from("sales_coach_analyses").update(doneUpdate).eq("id", id);
    // Colonne de supabase/migrations/call_publish.sql, écriture tolérante (sans
    // elle rien n'est publié dans HubSpot).
    const { error: factsErr } = await db.from("sales_coach_analyses").update({ call_facts: callFacts }).eq("id", id);
    if (factsErr) console.warn(`[sales-coach/analyze/${id}] call_facts not saved:`, factsErr.message);
    let hubspotUpdated: string[] = [];

    // Présence prouvée par la voix : un externe nommé a parlé dans le call. Écrit
    // avant le parcours de la carte, qui s'en sert pour dire si elle est sûre.
    try {
      const speakers = speakerCtx ?? (await loadSpeakerContext(speakerInput));
      const spoke = externalSpoke(parseTurns(transcriptForClaude), speakers);
      await db.from("sales_coach_analyses").update({ presence_verdict: spoke ? "external" : "unsure" }).eq("id", id);
    } catch (e) {
      console.warn(`[sales-coach/analyze/${id}] presence not checked:`, e instanceof Error ? e.message : e);
    }

    // Le meeting est maintenant `done` : on rescore le deal ET on persiste, pour
    // que KUNA, score BANT et Next move l'intègrent sans attendre un Rescore
    // manuel ou le cron. Le rescore lancé plus haut ne sert qu'au récap et ne
    // voyait pas encore ce meeting (filtre status = done).
    let recapScore: RecapDealScore | null = null;
    if (opts.silent) console.log(`[sales-coach/analyze/${id}] silent run: no card flow, no Slack`);
    if (dealId && audience === "prospect" && !opts.silent) {
      let fresh: Awaited<ReturnType<typeof scoreOneDeal>> | null = null;
      try {
        const scoreModel = await getModelPreference("deals_score", DEFAULT_SCORE_MODEL);
        fresh = await scoreOneDeal(dealId, row.user_id, scoreModel);
      } catch (e) {
        console.warn(`[sales-coach/analyze/${id}] deal score not computed:`, e instanceof Error ? e.message : e);
      }
      // Bascule du 30/11 (lib/sales-coach/card-flow.ts) : le parcours range le
      // score puis passe la carte en Scoping et écrit le score dans HubSpot si le
      // rapprochement est sûr ; sinon le score attend une confirmation (rien
      // n'est écrit sur le deal avant le ✅). Mode test par défaut : seules les
      // cartes "TEST - " sont écrites dans HubSpot.
      const flow = await runCardFlowAfterAnalysis(id, fresh, { previousTotal: previousBantTotal });
      hubspotUpdated = updatedFieldLabels(flow.publish);
      console.log(`[sales-coach/analyze/${id}] card flow: ${flow.status}${flow.detail ? ` (${flow.detail})` : ""}`);
      // Score affiché en tête du récap : celui de ce call, même s'il attend une
      // confirmation (il est alors présenté comme proposé, rien n'est appliqué).
      if (fresh) {
        recapScore = {
          bant: fresh.bant,
          kuna: fresh.kuna,
          notes: Object.fromEntries(fresh.components.filter((c) => c.key && c.note).map((c) => [c.key as string, c.note as string])),
          previousTotal: previousBantTotal,
          pending: flow.status === "confirmation_requested",
        };
        // Ce que ce meeting a changé au score du deal : vue "Meetings on this
        // account" de la fiche deal et outil get_account_meetings. Colonne de
        // supabase/migrations/sales_coach_no_deal.sql, écriture tolérante.
        const before = typeof dealScoreSummary?.total === "number" ? Math.round(dealScoreSummary.total) : null;
        const { error: changeErr } = await db
          .from("sales_coach_analyses")
          .update({
            deal_score_change: {
              before,
              model_before: before === null ? null : previousBantTotal !== null ? SCORE_MODEL : "v1",
              band_before: before === null ? null : scoreBand(before),
              after: Math.round(fresh.total),
              model: SCORE_MODEL,
              band: scoreBand(fresh.total),
              pending: flow.status === "confirmation_requested",
              scored_at: new Date().toISOString(),
            },
          })
          .eq("id", id);
        if (changeErr) console.warn(`[sales-coach/analyze/${id}] deal_score_change not saved:`, changeErr.message);
      }
    }

    // Call client : une note dans les activités de la carte client, si elle est sûre.
    if (dealId && audience === "client") {
      const published = await publishClientCall({ analysisId: id, via: "claap_call", actor: "sales_coach" });
      console.log(`[sales-coach/analyze/${id}] client note: ${published.publish?.note ?? published.skipped ?? "?"}`);
    }

    // Sales-coach Slack (DM coaching) - tire pour prospect ET client si
    // l'analyse a tourné. Le routing (mode test -> Arthur, mode prod -> deal
    // owner + participants) est géré dans sendSalesCoachSlack lui-même. On
    // n'envoie pas tant qu'aucun deal n'est attaché (rare côté client mais
    // possible côté prospect avant résolution manuelle).
    if (analysis && dealId && !opts.silent) {
      const slackRes = await sendSalesCoachSlack(db, id).catch((e) => ({
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      }));
      if (!slackRes.ok) {
        console.warn(`[sales-coach/analyze/${id}] coaching Slack send skipped:`, slackRes.error);
      }
      // Persist le résultat du send coaching pour pouvoir diagnostiquer
      // post-mortem sans creuser les logs Netlify. NULL sur succès efface une
      // éventuelle erreur d'un run précédent (cas re-trigger après fix).
      await db
        .from("sales_coach_analyses")
        .update({ slack_error: slackRes.ok ? null : (slackRes.error ?? "unknown error") })
        .eq("id", id);
    } else if (analysis && !dealId) {
      console.log(`[sales-coach/analyze/${id}] coaching Slack send deferred — no deal yet`);
    }

    // Meeting recap Slack — fires for both audiences. Routing/safety handled
    // inside (defaults to test mode via SLACK_MODE).
    if (recap && !opts.silent) {
      const recapSlackRes = await sendMeetingRecapSlack(db, id, { dealScore: recapScore, hubspotUpdated }).catch((e) => ({
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      }));
      if (!recapSlackRes.ok) {
        console.warn(`[sales-coach/analyze/${id}] recap Slack send skipped:`, recapSlackRes.error);
      }
      await db
        .from("sales_coach_analyses")
        .update({ meeting_recap_slack_error: recapSlackRes.ok ? null : (recapSlackRes.error ?? "unknown error") })
        .eq("id", id);
    }

    return { ok: true, scoreGlobal };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[sales-coach/analyze/${id}] error:`, msg);
    await db
      .from("sales_coach_analyses")
      .update({ status: "error", error_message: msg, updated_at: new Date().toISOString() })
      .eq("id", id);
    return { ok: false, status: 500, error: msg };
  }
}

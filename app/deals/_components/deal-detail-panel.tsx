"use client";

import * as React from "react";
import {
  X,
  Zap,
  AlertCircle,
  CheckCircle,
  TrendingUp,
  RefreshCw,
  Linkedin,
  Copy,
  Check,
  ChevronDown,
  Sparkles,
  ExternalLink,
} from "lucide-react";
import {
  type DealScore,
} from "@/lib/deal-scoring";
import type { RescoreJobStatus, RescoreResult } from "@/lib/deals/rescore";
import { COLORS } from "@/lib/design/tokens";
import { Card } from "@/components/ui/card";
import { SectionHeader } from "@/components/ui/section-header";
import { CompanyAvatar } from "@/components/ui/company-avatar";
import { IconButton } from "@/components/ui/icon-button";
import type { DealCommittee, KunaEntry, NextMove } from "@/lib/deals/kuna";
import type { Analysis, AnalysisEvent, DealDetails, Stage } from "../_helpers";
import { engagementTypeBadge, timeAgo } from "../_helpers";
import { DealLinkedinCard } from "./deal-linkedin-card";
import { DealNewsCard } from "./deal-news-card";
import { DealEventsTimeline } from "./deal-timeline-card";
import { DealAccountMeetings } from "./deal-account-meetings";
import { DealBantCard, DealHeaderSummary, ScorePill } from "./deal-header-summary";
import { DealNextMove } from "./deal-next-move";
import { DealCoachChat } from "./deal-coach-chat";
import { COMPACT_BAR_STYLE, useCompactHeader } from "./use-compact-header";
import {
  DealCommitteeCard,
  DealRetroplanningCard,
  DealStageStepper,
} from "./deal-strategy-cards";

// Rescore en fond : abandon du polling après 3 min (job perdu côté serveur).
const RESCORE_WATCHDOG_MS = 180_000;

type RescoreStartResponse = { status?: "running"; jobId?: string; error?: string };
type RescoreJobResponse = { status: RescoreJobStatus; result: RescoreResult | null; error: string | null };

/**
 * Lit une réponse de /api/deals/score. Une page HTML (timeout ou erreur de la
 * plateforme) donne un message lisible au lieu de "Unexpected token '<'".
 */
async function readRescoreResponse<T>(r: Response): Promise<T> {
  const ct = r.headers.get("content-type") ?? "";
  if (!ct.includes("application/json")) {
    throw new Error(r.status === 504 || r.status === 502 ? "the server timed out" : `unexpected server response (${r.status})`);
  }
  return (await r.json()) as T;
}

interface Props {
  details: DealDetails | null;
  loading: boolean;
  onClose: () => void;
  onRescore: (dealId: string, score: DealScore, reasoning: string, next_action: string) => void;
  stageLabel: string;
  stageColor: string;
  lastGlobalScoringAt?: string | null;
  // Étapes ouvertes du Sales Pipeline (hors nurture) pour le stepper.
  stages?: Stage[];
}

export function DealDetailPanel({
  details,
  loading,
  onClose,
  onRescore,
  stageLabel,
  stageColor: color,
  stages = [],
}: Props) {
  const [analysis, setAnalysis] = React.useState<Analysis | null>(null);
  const [analyzing, setAnalyzing] = React.useState(false);
  const [analysisStale, setAnalysisStale] = React.useState(false);
  const [analyzeError, setAnalyzeError] = React.useState("");
  const [showEngagements, setShowEngagements] = React.useState(false);
  const [engagementsShown, setEngagementsShown] = React.useState(5);
  // Pop-up "Discuss this deal" (CoachelloAI ciblé sur le deal, dossier complet).
  const [coachOpen, setCoachOpen] = React.useState(false);
  const [rescoring, setRescoring] = React.useState(false);
  // Issue du Rescore : score écrit dans HubSpot, ou pourquoi il ne l'a pas été (réglage, R1 scheduled...).
  const [rescoreNote, setRescoreNote] = React.useState<string | null>(null);
  const [localScore, setLocalScore] = React.useState<{
    score: DealScore;
    reasoning: string;
    next_action: string;
    next_move: NextMove | null;
    scoredAt: string;
    qualification: Record<string, string | null> | null;
    key_events: AnalysisEvent[];
    kuna: KunaEntry[] | null;
    committee: DealCommittee | null;
    goLiveDate: string | null;
  } | null>(null);

  // En-tête compact qui scrolle avec le contenu ; une barre de 44 px le
  // remplace dès qu'il passe sous elle.
  const { scrollRef, headerRef, compact: compactBar } = useCompactHeader(details?.id ?? null, !loading && !!details);

  // Deal affiché, lu par un Rescore en cours (cf. rescore).
  const currentDealRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    currentDealRef.current = details?.id ?? null;
    setAnalysis(null);
    setAnalysisStale(false);
    setAnalyzeError("");
    setAnalyzing(false);
    setShowEngagements(false);
    setEngagementsShown(5);
    setCoachOpen(false);
    setLocalScore(null);
    setRescoring(false);
    setRescoreNote(null);
  }, [details?.id]);


  // À l'ouverture du deal, on récupère l'analyse précédente si elle existe.
  // Permet d'afficher instantanément la dernière analyse sans bouton.
  React.useEffect(() => {
    if (!details?.id) return;
    const dealId = details.id;
    let aborted = false;
    (async () => {
      try {
        const r = await fetch(`/api/deals/analyze?dealId=${encodeURIComponent(dealId)}`);
        if (!r.ok) return;
        const data = await r.json();
        if (aborted) return;
        if (data.status === "done" && data.analysis) {
          setAnalysis(data.analysis as Analysis);
          setAnalysisStale(!!data.stale);
        } else if (data.status === "analyzing") {
          setAnalyzing(true);
        }
      } catch {
        /* silent - l'utilisateur peut toujours relancer manuellement */
      }
    })();
    return () => { aborted = true; };
  }, [details?.id]);

  // Polling tant que l'analyse tourne en arrière-plan (background function).
  // Watchdog : on abandonne après 3 min - signe d'une analyse morte côté BG.
  React.useEffect(() => {
    if (!analyzing || !details?.id) return;
    const dealId = details.id;
    let cancelled = false;
    const startedAt = Date.now();
    const tick = async () => {
      if (Date.now() - startedAt > 180_000) {
        setAnalyzeError("The analysis did not respond within 3 min. Restart it with the button.");
        setAnalyzing(false);
        return;
      }
      try {
        const r = await fetch(`/api/deals/analyze?dealId=${encodeURIComponent(dealId)}`);
        if (!r.ok) return;
        const data = await r.json();
        if (cancelled) return;
        if (data.status === "done" && data.analysis) {
          setAnalysis(data.analysis as Analysis);
          setAnalysisStale(false);
          setAnalyzing(false);
        } else if (data.status === "error") {
          setAnalyzeError(data.error || "Error during analysis");
          setAnalyzing(false);
        }
      } catch {
        /* on retentera au prochain tick */
      }
    };
    const interval = setInterval(tick, 3000);
    return () => { cancelled = true; clearInterval(interval); };
  }, [analyzing, details?.id]);

  const analyze = React.useCallback(async (opts?: { force?: boolean }) => {
    if (!details) return;
    setAnalyzeError("");
    setAnalyzing(true);
    try {
      const r = await fetch("/api/deals/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dealId: details.id, force: opts?.force === true }),
      });
      const ct = r.headers.get("content-type") ?? "";
      if (!ct.includes("application/json")) {
        throw new Error("The server returned an unexpected response. Try again in a moment.");
      }
      const data = await r.json();
      if (!r.ok) throw new Error(data.error ?? "Error");

      // Réponse "done" (cache frais OU dev inline qui vient de finir).
      if (data.status === "done" && data.analysis) {
        setAnalysis(data.analysis as Analysis);
        setAnalysisStale(false);
        setAnalyzing(false);
        return;
      }

      // Analyse en cours côté background function : afficher la stale si elle
      // existe et basculer en polling.
      if (data.analysis) {
        setAnalysis(data.analysis as Analysis);
        setAnalysisStale(!!data.stale);
      }
      setAnalyzing(true);
    } catch (e) {
      setAnalyzeError(e instanceof Error ? e.message : "Error");
      setAnalyzing(false);
    }
  }, [details]);

  // Rescore : en prod, POST renvoie un job (le scoring dépasse la limite
  // synchrone de Netlify) que l'on poll jusqu'au résultat ; en dev, le
  // résultat arrive directement. Un Rescore qui finit après un changement de
  // fiche met à jour la liste, pas la fiche affichée.
  const rescore = React.useCallback(async () => {
    if (!details) return;
    const dealId = details.id;
    const isCurrent = () => currentDealRef.current === dealId;
    setRescoring(true);
    setRescoreNote(null);
    try {
      const r = await fetch("/api/deals/score", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dealId }),
      });
      const data = await readRescoreResponse<RescoreStartResponse & Partial<RescoreResult>>(r);
      // Score non calculé (sortie IA incomplète...) : le précédent est gardé, on le dit.
      if (!r.ok) throw new Error(data.error ?? r.statusText);

      let result: RescoreResult;
      if (data.status === "running" && data.jobId) {
        const jobId = data.jobId;
        const startedAt = Date.now();
        for (;;) {
          if (Date.now() - startedAt > RESCORE_WATCHDOG_MS) throw new Error("no result after 3 min");
          await new Promise((resolve) => setTimeout(resolve, 3000));
          let job: RescoreJobResponse;
          try {
            job = await readRescoreResponse<RescoreJobResponse>(await fetch(`/api/deals/score?jobId=${encodeURIComponent(jobId)}`));
          } catch {
            continue; // coupure réseau passagère : prochain tick
          }
          if (job.status === "done" && job.result) {
            result = job.result;
            break;
          }
          if (job.status === "error") throw new Error(job.error ?? "unknown error");
        }
      } else {
        result = data as RescoreResult;
      }

      const newScore: DealScore = { total: result.total, components: result.components, reliability: result.reliability };
      onRescore(dealId, newScore, result.reasoning ?? "", result.next_action ?? "");
      if (!isCurrent()) return;
      setLocalScore({
        score: newScore,
        reasoning: result.reasoning ?? "",
        next_action: result.next_action ?? "",
        next_move: result.next_move ?? null,
        scoredAt: new Date().toISOString(),
        qualification: result.qualification ?? null,
        key_events: Array.isArray(result.key_events) ? result.key_events : [],
        kuna: Array.isArray(result.kuna) ? result.kuna : null,
        committee: result.committee ?? null,
        goLiveDate: result.go_live_date ?? null,
      });
      // Valeur inchangée : rien à signaler, HubSpot porte déjà ce score.
      const sync = result.hubspot;
      setRescoreNote(
        !sync || sync.reason === "same_value"
          ? null
          : sync.written
            ? `Score ${sync.score} written to HubSpot.`
            : `Score ${sync.score} saved in CoachelloHQ, not written to HubSpot: ${sync.label ?? sync.reason}.`,
      );
    } catch (e) {
      if (isCurrent()) {
        setRescoreNote(`Rescore failed: ${e instanceof Error ? e.message : "network error"}. The previous score is kept.`);
      }
    } finally {
      if (isCurrent()) setRescoring(false);
    }
  }, [details, onRescore]);

  if (loading || !details) {
    return (
      <div
        style={{
          flex: 1,
          minWidth: 0,
          background: COLORS.bgCard,
          borderLeft: `1px solid ${COLORS.line}`,
          padding: 24,
          overflow: "auto",
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {[80, 60, 70, 50, 40].map((w, i) => (
            <div
              key={i}
              className="animate-pulse"
              style={{ height: 14, background: COLORS.line, borderRadius: 6, width: `${w}%` }}
            />
          ))}
        </div>
      </div>
    );
  }

  const activeScore = localScore?.score ?? details.score;
  const activeReasoning = localScore?.reasoning ?? details.reasoning;
  const activeNextAction = localScore?.next_action ?? details.next_action;
  // Un rescore à l'ancien format (texte seul) ne doit pas laisser un next_move périmé.
  const activeNextMove = localScore ? localScore.next_move : details.next_move;
  const activeScoredAt = localScore?.scoredAt ?? details.scoredAt;
  // Un rescore sans KUNA lisible garde la qualification précédente (cf persistDealScore).
  const activeKuna = localScore?.kuna ?? details.kuna;
  const activeCommittee = localScore?.kuna ? localScore.committee : details.committee;
  const activeGoLive = localScore?.kuna ? localScore.goLiveDate : details.goLiveDate;
  // Topo en une phrase (offre AI / Hybrid / Human, avancement), écrit par le scoring.
  const activeSummary = (localScore ? localScore.qualification?.summary : details.qualification?.summary) ?? null;
  const threading = details.threading ?? { active: [], windowDays: 30 };
  const stepperVisible = stages.some((st) => st.id === details.dealstage);
  const amountNum = parseFloat(details.amount);
  const companyName = details.company?.name || details.dealname;

  const metaParts = [
    !stepperVisible && stageLabel ? (
      <span key="stage" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
        <span style={{ width: 8, height: 8, borderRadius: "50%", background: color }} />
        <span style={{ fontWeight: 500, color: COLORS.ink1 }}>{stageLabel}</span>
      </span>
    ) : null,
    details.company?.industry ? <span key="industry">{details.company.industry.replace(/_/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase())}</span> : null,
    details.company?.employees ? <span key="employees">{parseInt(details.company.employees, 10).toLocaleString("en-GB")} employees</span> : null,
    details.ownerName ? <span key="owner">{details.ownerName}</span> : null,
  ]
    .filter(Boolean)
    .flatMap((el, i) => (i === 0 ? [el] : [<span key={`sep-${i}`} aria-hidden="true">·</span>, el]));

  const hubspotUrl = `https://app.hubspot.com/contacts/_/deal/${details.id}`;

  return (
    <div
      style={{
        flex: 1,
        minWidth: 0,
        background: COLORS.bgPage,
        borderLeft: `1px solid ${COLORS.line}`,
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        position: "relative",
      }}
    >
      {/* Barre collante (44 px) : apparaît quand l'en-tête compact sort de la
          vue. En surimpression, pour ne pas faire sauter le contenu. */}
      {compactBar && (
        <div style={COMPACT_BAR_STYLE}>
          <CompanyAvatar name={companyName} size={24} rounded="md" />
          <span style={{ fontSize: 14, fontWeight: 600, color: COLORS.ink0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 }}>
            {details.dealname}
          </span>
          {activeScore && <ScorePill total={activeScore.total} size="sm" />}
          <span style={{ fontSize: 12, color: COLORS.ink3, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 }}>
            {[stageLabel, amountNum > 0 ? `${(amountNum / 1000).toFixed(0)}k€` : null].filter(Boolean).join(" · ")}
          </span>
          <div style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <DiscussButton onClick={() => setCoachOpen(true)} label="Discuss" />
            <RescoreButton onClick={rescore} rescoring={rescoring} scoredAt={activeScoredAt} iconOnly />
            <IconButton icon={X} aria-label="Close" onClick={onClose} variant="ghost" />
          </div>
        </div>
      )}

      <div ref={scrollRef} style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
        {/* En-tête compact (~80 px), qui scrolle avec le contenu. */}
        <div
          ref={headerRef}
          style={{
            padding: "10px 20px",
            background: COLORS.bgCard,
            borderBottom: `1px solid ${COLORS.line}`,
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            <CompanyAvatar name={companyName} size={32} rounded="md" />
            <h2
              style={{
                fontSize: 15,
                fontWeight: 700,
                color: COLORS.ink0,
                margin: 0,
                letterSpacing: "-0.01em",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
                minWidth: 0,
                flexShrink: 1,
              }}
            >
              {details.dealname}
            </h2>
            {/* La forme /_/ laisse HubSpot résoudre le portail actif : pas de
                dépendance à une variable d'environnement. */}
            <a
              href={hubspotUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Open this deal in HubSpot"
              title="Open this deal in HubSpot"
              style={{ display: "inline-flex", color: COLORS.ink3, flexShrink: 0 }}
            >
              <ExternalLink size={13} />
            </a>
            <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: COLORS.ink2, whiteSpace: "nowrap", overflow: "hidden", minWidth: 0, flexShrink: 2 }}>
              {metaParts}
            </div>
            <div style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
              <DiscussButton onClick={() => setCoachOpen(true)} label="Discuss this deal" />
              <RescoreButton onClick={rescore} rescoring={rescoring} scoredAt={activeScoredAt} />
              <IconButton icon={X} aria-label="Close" onClick={onClose} variant="ghost" />
            </div>
          </div>
          {activeSummary ? (
            <p
              title="Written by the AI at the last scoring, from the calls, emails and Slack"
              style={{ margin: 0, paddingLeft: 42, display: "flex", alignItems: "flex-start", gap: 7, fontSize: 13, lineHeight: 1.5, color: COLORS.ink1 }}
            >
              <Sparkles size={13} color={COLORS.brand} aria-hidden="true" style={{ flexShrink: 0, marginTop: 3 }} />
              <span>{activeSummary}</span>
            </p>
          ) : activeScore ? (
            <p style={{ margin: 0, paddingLeft: 42, fontSize: 12, color: COLORS.ink3 }}>
              No summary yet: it is written at the next rescore.
            </p>
          ) : null}
          <div style={{ paddingLeft: 42 }}>
            <DealHeaderSummary
              score={activeScore}
              scoredAt={activeScoredAt}
              onRescore={rescore}
              rescoring={rescoring}
              amountNum={isNaN(amountNum) ? 0 : amountNum}
              closedate={details.closedate}
              createdate={details.createdate}
              stageLabel={stageLabel}
              events={details.events}
              threading={threading}
              trailing={stepperVisible ? <DealStageStepper stages={stages} currentStageId={details.dealstage} compact /> : undefined}
            />
          </div>
          {rescoreNote && (
            <div style={{ padding: "8px 12px", borderRadius: 8, background: COLORS.bgSoft, border: `1px solid ${COLORS.line}`, fontSize: 12, color: COLORS.ink2 }}>
              {rescoreNote}
            </div>
          )}
        </div>

          {/* Body : score BANT (avec le KUNA dépliable), next move, committee
              et retroplanning, puis les sections historiques. */}
          <div style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0, padding: "18px 20px" }}>
          <DealBantCard score={activeScore} kuna={activeKuna} reasoning={activeReasoning} scoredAt={activeScoredAt} onRescore={rescore} rescoring={rescoring} />

          {/* Next move juste sous le score ; son bouton ouvre la pop-up de discussion. */}
          {(activeNextMove || activeNextAction) && (
            <DealNextMove move={activeNextMove} text={activeNextAction} onAsk={() => setCoachOpen(true)} />
          )}

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 14, alignItems: "start" }}>
            <DealCommitteeCard committee={activeCommittee} threading={threading} />
            <DealRetroplanningCard goLiveDate={activeGoLive} />
          </div>

          {/* Timeline — étapes pipeline + réunions Claap + événements clés extraits
              par l'IA (scoring + analyse approfondie, fusionnés) */}
          <DealEventsTimeline
            events={details.events}
            meetings={details.meetings}
            analysisEvents={[
              ...((localScore?.key_events ?? details.keyEvents) ?? []),
              ...(analysis?.evenements_cles ?? []),
            ]}
          />

          {/* Tous les meetings Claap du compte : note de coaching, score du deal
              avant / après chaque meeting, bande (lib/deals/account-meetings.ts). */}
          {details.id && <DealAccountMeetings dealId={details.id} />}

          {/* Deep AI analysis — prominent CTA in Coachello brand (placed right under the score) */}
          {!analysis && (
            <button
              type="button"
              onClick={() => analyze()}
              disabled={analyzing}
              style={{
                width: "100%",
                padding: "14px 20px",
                borderRadius: 10,
                background: analyzing ? COLORS.brandDark : COLORS.brand,
                color: "#fff",
                border: "none",
                fontSize: 14,
                fontWeight: 700,
                letterSpacing: "0.04em",
                textTransform: "uppercase",
                cursor: analyzing ? "default" : "pointer",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 10,
                boxShadow: "0 2px 8px rgba(240, 21, 99, 0.25)",
                transition: "background 0.15s, box-shadow 0.15s",
              }}
              onMouseEnter={(e) => {
                if (!analyzing) {
                  e.currentTarget.style.background = COLORS.brandDark;
                  e.currentTarget.style.boxShadow = "0 4px 14px rgba(240, 21, 99, 0.35)";
                }
              }}
              onMouseLeave={(e) => {
                if (!analyzing) {
                  e.currentTarget.style.background = COLORS.brand;
                  e.currentTarget.style.boxShadow = "0 2px 8px rgba(240, 21, 99, 0.25)";
                }
              }}
            >
              {analyzing ? (
                <RefreshCw size={16} className="animate-spin" />
              ) : (
                <Sparkles size={16} />
              )}
              {analyzing ? "Analyzing…" : "Deep analysis"}
            </button>
          )}
          {analyzeError && (
            <div
              style={{
                color: COLORS.err,
                fontSize: 12,
                padding: "10px 12px",
                background: COLORS.errBg,
                borderRadius: 8,
              }}
            >
              {analyzeError}
            </div>
          )}
          {analysis && (
            <Card padding={16}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }}>
                <SectionHeader title="Deep analysis" />
                {(analyzing || analysisStale) && (
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      fontSize: 11,
                      fontWeight: 600,
                      color: analyzing ? COLORS.brand : COLORS.ink3,
                      padding: "3px 8px",
                      borderRadius: 999,
                      background: analyzing ? COLORS.errBg : COLORS.bgSoft,
                    }}
                  >
                    {analyzing ? (
                      <>
                        <RefreshCw size={11} className="animate-spin" />
                        Updating
                      </>
                    ) : (
                      "Analysis outdated"
                    )}
                  </span>
                )}
              </div>
              <AnalysisView analysis={analysis} onReanalyze={() => analyze({ force: true })} />
            </Card>
          )}

          {/* Contacts */}
          {details.contacts.length > 0 && (
            <Card padding={16} id="deal-contacts-section">
              <SectionHeader title={`Contacts (${details.contacts.length})`} />
              {details.contacts.map((c, i) => (
                <ContactRow key={c.id} contact={c} last={i === details.contacts.length - 1} />
              ))}
            </Card>
          )}

          {/* LinkedIn enrichment (Bright Data) */}
          {details.contacts.length > 0 && details.id && <DealLinkedinCard dealId={details.id} />}

          {/* News Tavily (signaux business) */}
          {details.id && <DealNewsCard dealId={details.id} />}

          {/* Recent activity collapsible */}
          {details.engagements.length > 0 && (
            <Card padding={14}>
              <button
                onClick={() => setShowEngagements((v) => !v)}
                style={{
                  width: "100%",
                  background: "none",
                  border: "none",
                  cursor: "pointer",
                  padding: 0,
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                }}
              >
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    color: COLORS.ink3,
                    textTransform: "uppercase",
                    letterSpacing: "0.06em",
                  }}
                >
                  Recent activity ({details.engagements.length})
                </span>
                <ChevronDown
                  size={12}
                  style={{
                    color: COLORS.ink3,
                    marginLeft: "auto",
                    transform: showEngagements ? "rotate(180deg)" : "rotate(0deg)",
                    transition: "transform 0.15s",
                  }}
                />
              </button>
              {showEngagements && (
                <>
                  <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 10 }}>
                    {details.engagements.slice(0, engagementsShown).map((e, i, shown) => (
                      <div
                        key={i}
                        style={{
                          paddingBottom: 10,
                          borderBottom:
                            i < shown.length - 1 ? `1px solid ${COLORS.line}` : "none",
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 3 }}>
                          <span
                            style={{
                              fontSize: 10,
                              padding: "1px 6px",
                              borderRadius: 999,
                              background: COLORS.bgSoft,
                              color: COLORS.ink1,
                              fontWeight: 600,
                            }}
                          >
                            {engagementTypeBadge(e.type)}
                          </span>
                          {e.date && (
                            <span style={{ fontSize: 10, color: COLORS.ink4 }}>{e.date}</span>
                          )}
                        </div>
                        <p
                          style={{
                            fontSize: 12,
                            color: COLORS.ink2,
                            margin: 0,
                            lineHeight: 1.5,
                            whiteSpace: "pre-wrap",
                          }}
                        >
                          {e.body}
                        </p>
                      </div>
                    ))}
                  </div>
                  {engagementsShown < details.engagements.length && (
                    <button
                      type="button"
                      onClick={() => setEngagementsShown((n) => n + 5)}
                      style={{
                        marginTop: 12,
                        fontSize: 12,
                        fontWeight: 600,
                        color: COLORS.brand,
                        background: "none",
                        border: "none",
                        cursor: "pointer",
                        padding: 0,
                      }}
                    >
                      Load more ({details.engagements.length - engagementsShown})
                    </button>
                  )}
                </>
              )}
            </Card>
          )}

          </div>
      </div>

      {/* Toujours monté (pop-up fermée = rien d'affiché) : la conversation
          survit à la fermeture, et repart de zéro au changement de deal. */}
      <DealCoachChat
        key={details.id}
        dealId={details.id}
        dealName={details.dealname}
        open={coachOpen}
        onClose={() => setCoachOpen(false)}
      />
    </div>
  );
}

// Boutons de l'en-tête, partagés par l'en-tête compact et la barre collante.
function DiscussButton({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-haspopup="dialog"
      title="Chat with CoachelloAI about this deal, with its transcripts, emails and Slack"
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        height: 30,
        padding: "0 11px 0 6px",
        borderRadius: 8,
        background: COLORS.brandTintSoft,
        color: COLORS.brand,
        border: `1px solid ${COLORS.brand}`,
        cursor: "pointer",
        fontSize: 12.5,
        fontWeight: 600,
        whiteSpace: "nowrap",
        transition: "background 0.15s",
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.background = COLORS.brandTint;
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.background = COLORS.brandTintSoft;
      }}
    >
      <img src="/3d-claude-ai-logo.jpg" alt="" style={{ width: 18, height: 18, borderRadius: 4 }} />
      {label}
    </button>
  );
}

function RescoreButton({ onClick, rescoring, scoredAt, iconOnly = false }: { onClick: () => void; rescoring: boolean; scoredAt: string | null; iconOnly?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={rescoring}
      aria-label="Rescore this deal"
      title={scoredAt ? `Scored ${timeAgo(scoredAt)}` : "Rescore this deal"}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        height: 30,
        width: iconOnly ? 30 : undefined,
        padding: iconOnly ? 0 : "0 12px",
        borderRadius: 8,
        background: COLORS.ink0,
        color: "#fff",
        border: "none",
        cursor: rescoring ? "default" : "pointer",
        fontSize: 12.5,
        fontWeight: 600,
        opacity: rescoring ? 0.7 : 1,
        transition: "background 0.15s, opacity 0.15s",
      }}
      onMouseEnter={(e) => {
        if (!rescoring) e.currentTarget.style.background = COLORS.ink1;
      }}
      onMouseLeave={(e) => {
        if (!rescoring) e.currentTarget.style.background = COLORS.ink0;
      }}
    >
      {rescoring ? <RefreshCw size={13} className="animate-spin" /> : <Zap size={13} />}
      {iconOnly ? null : rescoring ? "Scoring…" : "Rescore"}
    </button>
  );
}

function ContactRow({
  contact,
  last,
}: {
  contact: { id: string; name: string; jobTitle: string; email: string; linkedinUrl: string | null };
  last: boolean;
}) {
  const [msgState, setMsgState] = React.useState<"idle" | "loading" | "done">("idle");
  const [msg, setMsg] = React.useState("");
  const [copied, setCopied] = React.useState(false);

  async function generateMsg() {
    setMsgState("loading");
    try {
      const r = await fetch("/api/linkedin/message", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: contact.name, jobTitle: contact.jobTitle, company: "", industry: "" }),
      });
      const data = await r.json();
      setMsg(data.message ?? "");
      setMsgState("done");
    } catch {
      setMsgState("idle");
    }
  }

  async function copyMsg() {
    await navigator.clipboard.writeText(msg);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div
      style={{
        paddingTop: 10,
        paddingBottom: last ? 0 : 10,
        borderBottom: last ? "none" : `1px solid ${COLORS.line}`,
      }}
    >
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: COLORS.ink0 }}>{contact.name}</div>
          {contact.jobTitle && <div style={{ fontSize: 11, color: COLORS.ink2 }}>{contact.jobTitle}</div>}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          {contact.linkedinUrl && (
            <a href={contact.linkedinUrl} target="_blank" rel="noreferrer" style={{ color: "#0a66c2", display: "flex" }} aria-label="LinkedIn profile">
              <Linkedin size={14} />
            </a>
          )}
          {contact.email && (
            <a
              href={`mailto:${contact.email}`}
              style={{ fontSize: 11, color: COLORS.brand, textDecoration: "none" }}
            >
              {contact.email}
            </a>
          )}
        </div>
      </div>
      {contact.linkedinUrl && msgState !== "done" && (
        <button
          onClick={generateMsg}
          disabled={msgState === "loading"}
          style={{
            marginTop: 6,
            fontSize: 11,
            padding: "3px 10px",
            borderRadius: 6,
            border: `1px solid ${COLORS.line}`,
            background: COLORS.bgCard,
            color: COLORS.ink1,
            cursor: msgState === "loading" ? "not-allowed" : "pointer",
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
          }}
        >
          {msgState === "loading" ? (
            <>
              <RefreshCw size={10} className="animate-spin" /> Generating…
            </>
          ) : (
            <>
              <Linkedin size={10} /> LinkedIn message
            </>
          )}
        </button>
      )}
      {msgState === "done" && msg && (
        <div
          style={{
            marginTop: 6,
            padding: "8px 10px",
            background: COLORS.bgSoft,
            borderRadius: 6,
            border: `1px solid ${COLORS.line}`,
            position: "relative",
          }}
        >
          <p style={{ fontSize: 11, color: COLORS.ink1, margin: 0, lineHeight: 1.5, paddingRight: 24 }}>
            {msg}
          </p>
          <button
            onClick={copyMsg}
            style={{
              position: "absolute",
              top: 6,
              right: 6,
              background: "none",
              border: "none",
              cursor: "pointer",
              color: copied ? COLORS.ok : COLORS.ink3,
            }}
            aria-label="Copy"
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
          </button>
        </div>
      )}
    </div>
  );
}

function AnalysisView({ analysis, onReanalyze }: { analysis: Analysis; onReanalyze: () => void }) {
  const riskColors: Record<string, string> = {
    Faible: COLORS.ok,
    Moyen: COLORS.warn,
    "Élevé": COLORS.err,
  };
  // Display-only FR->EN maps (the raw values come from the AI and are kept as the
  // color/comparison keys above; we only translate what is shown on screen).
  const RISK_EN: Record<string, string> = { Faible: "Low", Moyen: "Medium", "Élevé": "High" };
  const MOMENTUM_EN: Record<string, string> = { "En accélération": "Accelerating", Stable: "Stable", "En perte de vitesse": "Losing momentum" };
  const PRIORITY_EN: Record<string, string> = { Urgent: "Urgent", Moyen: "Medium", Faible: "Low" };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <span style={{ fontSize: 12, color: COLORS.ink2 }}>Risk level:</span>
        <span
          style={{
            fontSize: 12,
            fontWeight: 700,
            padding: "2px 8px",
            borderRadius: 999,
            color: riskColors[analysis.riskLevel] ?? COLORS.ink1,
            background: (riskColors[analysis.riskLevel] ?? COLORS.ink1) + "18",
          }}
        >
          {RISK_EN[analysis.riskLevel] ?? analysis.riskLevel}
        </span>
      </div>
      <p style={{ fontSize: 13, color: COLORS.ink1, lineHeight: 1.6, margin: 0 }}>
        {analysis.synthese ?? analysis.summary}
      </p>

      {analysis.dynamique && (
        <div
          style={{
            padding: "10px 12px",
            background: COLORS.bgSoft,
            borderRadius: 8,
            border: `1px solid ${COLORS.line}`,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
            <TrendingUp size={11} style={{ color: COLORS.ink2 }} />
            <span style={{ fontSize: 11, fontWeight: 600, color: COLORS.ink1 }}>Deal momentum</span>
            <span
              style={{
                fontSize: 10,
                fontWeight: 700,
                padding: "1px 7px",
                borderRadius: 999,
                color:
                  analysis.dynamique.momentum === "En accélération"
                    ? COLORS.ok
                    : analysis.dynamique.momentum === "En perte de vitesse"
                      ? COLORS.err
                      : COLORS.warn,
                background:
                  analysis.dynamique.momentum === "En accélération"
                    ? COLORS.okBg
                    : analysis.dynamique.momentum === "En perte de vitesse"
                      ? COLORS.errBg
                      : "#fef9c3",
              }}
            >
              {MOMENTUM_EN[analysis.dynamique.momentum] ?? analysis.dynamique.momentum}
            </span>
          </div>
          <p style={{ fontSize: 12, color: COLORS.ink2, margin: 0, lineHeight: 1.5 }}>
            {analysis.dynamique.analyse}
          </p>
        </div>
      )}

      {analysis.qualification && (
        <div style={{ borderRadius: 8, border: `1px solid ${COLORS.line}`, overflow: "hidden" }}>
          <div
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: COLORS.ink1,
              padding: "6px 12px",
              background: COLORS.bgSoft,
              borderBottom: `1px solid ${COLORS.line}`,
            }}
          >
            Qualification (analysis)
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr" }}>
            {[
              { key: "budget", label: "Budget", color: "#0369a1" },
              { key: "authority", label: "Authority", color: "#7c3aed" },
              { key: "need", label: "Need", color: "#b45309" },
              { key: "timeline", label: "Timeline", color: "#0f766e" },
              { key: "fit", label: "Strategic fit", color: COLORS.ok },
            ].map(({ key, label, color: c }) => {
              const val = analysis.qualification?.[key as keyof typeof analysis.qualification];
              if (!val) return null;
              return (
                <div
                  key={key}
                  style={{
                    padding: "6px 12px",
                    borderBottom: `1px solid ${COLORS.line}`,
                    borderRight: `1px solid ${COLORS.line}`,
                  }}
                >
                  <div style={{ fontSize: 10, fontWeight: 700, color: c, marginBottom: 2 }}>{label}</div>
                  <div style={{ fontSize: 12, color: COLORS.ink1, lineHeight: 1.4 }}>{val}</div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {(analysis.scoreInsight ?? analysis.scoringInsight) && (
        <div
          style={{
            padding: "10px 12px",
            background: COLORS.infoBg,
            borderRadius: 8,
            border: "1px solid #c7d2fe",
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 600, color: COLORS.info, marginBottom: 3 }}>
            Score insight
          </div>
          <p style={{ fontSize: 12, color: COLORS.info, margin: 0, lineHeight: 1.5 }}>
            {analysis.scoreInsight ?? analysis.scoringInsight}
          </p>
        </div>
      )}

      {(analysis.signaux?.positifs ?? analysis.positiveSignals)?.length > 0 && (
        <div>
          <div style={{ fontSize: 11, fontWeight: 600, color: COLORS.ok, marginBottom: 4, display: "flex", alignItems: "center", gap: 4 }}>
            <CheckCircle size={12} /> Positive signals
          </div>
          {(analysis.signaux?.positifs ?? analysis.positiveSignals ?? []).map((s, i) => (
            <div
              key={i}
              style={{
                fontSize: 12,
                color: COLORS.ink1,
                marginBottom: 3,
                paddingLeft: 12,
                position: "relative",
              }}
            >
              <span style={{ position: "absolute", left: 0, color: COLORS.ok }}>·</span>
              {s}
            </div>
          ))}
        </div>
      )}

      {(analysis.signaux?.negatifs ?? analysis.negativeSignals)?.length > 0 && (
        <div>
          <div style={{ fontSize: 11, fontWeight: 600, color: COLORS.err, marginBottom: 4, display: "flex", alignItems: "center", gap: 4 }}>
            <AlertCircle size={12} /> Points of attention
          </div>
          {(analysis.signaux?.negatifs ?? analysis.negativeSignals ?? []).map((s, i) => (
            <div
              key={i}
              style={{
                fontSize: 12,
                color: COLORS.ink1,
                marginBottom: 3,
                paddingLeft: 12,
                position: "relative",
              }}
            >
              <span style={{ position: "absolute", left: 0, color: COLORS.err }}>·</span>
              {s}
            </div>
          ))}
        </div>
      )}

      {analysis.risques?.length > 0 && (
        <div>
          <div
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: COLORS.warn,
              marginBottom: 4,
              display: "flex",
              alignItems: "center",
              gap: 4,
            }}
          >
            <AlertCircle size={12} /> Identified risks
          </div>
          {analysis.risques.map((r, i) => (
            <div
              key={i}
              style={{
                fontSize: 12,
                color: COLORS.ink1,
                marginBottom: 4,
                display: "flex",
                alignItems: "flex-start",
                gap: 6,
              }}
            >
              <span
                style={{
                  fontSize: 9,
                  fontWeight: 700,
                  padding: "1px 5px",
                  borderRadius: 999,
                  marginTop: 2,
                  whiteSpace: "nowrap",
                  color:
                    r.severite === "Élevé"
                      ? COLORS.err
                      : r.severite === "Moyen"
                        ? COLORS.warn
                        : COLORS.ink2,
                  background:
                    r.severite === "Élevé"
                      ? COLORS.errBg
                      : r.severite === "Moyen"
                        ? "#fef9c3"
                        : COLORS.bgSoft,
                }}
              >
                {RISK_EN[r.severite] ?? r.severite}
              </span>
              {r.risque}
            </div>
          ))}
        </div>
      )}

      {((analysis.prochaines_etapes?.length ?? 0) > 0 || (analysis.nextSteps?.length ?? 0) > 0) && (
        <div>
          <div
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: COLORS.ink1,
              marginBottom: 4,
              display: "flex",
              alignItems: "center",
              gap: 4,
            }}
          >
            <TrendingUp size={12} /> Next steps
          </div>
          {analysis.prochaines_etapes
            ? analysis.prochaines_etapes.map((s, i) => (
                <div
                  key={i}
                  style={{
                    fontSize: 12,
                    color: COLORS.ink1,
                    marginBottom: 6,
                    paddingLeft: 14,
                    position: "relative",
                  }}
                >
                  <span style={{ position: "absolute", left: 0, color: COLORS.brand, fontWeight: 700 }}>{i + 1}.</span>
                  <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                    <span
                      style={{
                        fontSize: 9,
                        fontWeight: 700,
                        padding: "1px 5px",
                        borderRadius: 999,
                        color:
                          s.priorite === "Urgent"
                            ? COLORS.err
                            : s.priorite === "Moyen"
                              ? COLORS.warn
                              : COLORS.ink2,
                        background:
                          s.priorite === "Urgent"
                            ? COLORS.errBg
                            : s.priorite === "Moyen"
                              ? "#fef9c3"
                              : COLORS.bgSoft,
                      }}
                    >
                      {PRIORITY_EN[s.priorite] ?? s.priorite}
                    </span>
                    <span>{s.action}</span>
                  </div>
                  {s.impact && (
                    <div style={{ fontSize: 11, color: COLORS.ink2, marginTop: 1, fontStyle: "italic" }}>
                      {s.impact}
                    </div>
                  )}
                </div>
              ))
            : (analysis.nextSteps ?? []).map((s, i) => (
                <div
                  key={i}
                  style={{
                    fontSize: 12,
                    color: COLORS.ink1,
                    marginBottom: 3,
                    paddingLeft: 14,
                    position: "relative",
                  }}
                >
                  <span style={{ position: "absolute", left: 0, color: COLORS.brand }}>{i + 1}.</span>
                  {s}
                </div>
              ))}
        </div>
      )}

      <button
        onClick={onReanalyze}
        style={{
          padding: "6px 14px",
          borderRadius: 6,
          background: "none",
          border: `1px solid ${COLORS.line}`,
          color: COLORS.ink2,
          fontSize: 11,
          cursor: "pointer",
          alignSelf: "flex-start",
        }}
      >
        Re-analyze
      </button>
    </div>
  );
}

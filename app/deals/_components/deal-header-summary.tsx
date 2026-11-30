"use client";

import * as React from "react";
import { AlertTriangle, ChevronDown, Clock, Lock, RefreshCw, Target, Zap } from "lucide-react";
import { scoreBadge, type DealScore } from "@/lib/deal-scoring";
import {
  BANT_LOCK_MIN,
  BANT_UNSCORED_KEYS,
  computeBantScore,
  criterionCredit,
  criterionEvidence,
  criterionEvidenceText,
  CRITERION_GOALS,
  isBantComponents,
  nextBandGap,
  SCORE_BAND_DISPLAY,
  SCORE_THRESHOLDS,
  type BantLevel,
  type CriterionEvidence,
} from "@/lib/deals/bant";
import { KUNA_CONFIDENCE, KUNA_DIMENSIONS, type DealThreading, type KunaEntry } from "@/lib/deals/kuna";
import { COLORS } from "@/lib/design/tokens";
import { Card } from "@/components/ui/card";
import type { DealEvent } from "../_helpers";
import { daysSince, timeAgo } from "../_helpers";
import { BlockTitle } from "./kuna-ui";

// ─── Pastille de score ──────────────────────────────────────────────────────

/** Score + bande HubSpot (Opportunity low / medium / high, Qualified opportunity). */
export function ScorePill({ total, size = "md" }: { total: number; size?: "sm" | "md" }) {
  const badge = scoreBadge(total);
  return (
    <span
      title={`Qualification score ${total}/100 (BANT)`}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        height: size === "sm" ? 22 : 24,
        padding: "0 9px",
        borderRadius: 999,
        background: badge.bg,
        color: badge.text,
        fontSize: 12,
        fontWeight: 600,
        whiteSpace: "nowrap",
        flexShrink: 0,
      }}
    >
      <span style={{ fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{total}</span>
      {badge.label}
    </span>
  );
}

const Sep = () => <span aria-hidden="true" style={{ width: 1, height: 14, background: COLORS.lineStrong, flexShrink: 0 }} />;

function Fact({ children, tone }: { children: React.ReactNode; tone?: "err" | "muted" }) {
  return (
    <span style={{ fontSize: 12.5, whiteSpace: "nowrap", color: tone === "err" ? COLORS.err : tone === "muted" ? COLORS.ink3 : COLORS.ink2 }}>
      {children}
    </span>
  );
}

const strong = (s: React.ReactNode, color: string = COLORS.ink0) => <b style={{ fontWeight: 600, color }}>{s}</b>;

/**
 * Deuxième ligne de l'en-tête compact : pastille de score + faits clés
 * (montant, close date, dernière réponse du prospect, âge). Le détail du score
 * est dans la carte BANT, en tête du body.
 */
export function DealHeaderSummary({
  score,
  scoredAt,
  onRescore,
  rescoring,
  amountNum,
  closedate,
  createdate,
  stageLabel,
  events,
  threading,
  trailing,
}: {
  score: DealScore | null;
  scoredAt: string | null;
  onRescore: () => void;
  rescoring: boolean;
  amountNum: number;
  closedate: string;
  createdate: string;
  stageLabel: string;
  events: DealEvent[];
  threading: DealThreading;
  /** Élément aligné à droite (stepper compact). */
  trailing?: React.ReactNode;
}) {
  const closeDelta = daysSince(closedate); // > 0 = dépassée
  const closeLabel = closedate
    ? new Date(closedate).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })
    : null;
  const lastReply = threading.active[0];
  const age = daysSince(createdate);
  const stageEntry = events.find((e) => e.kind === "stage" && e.label.trim() === stageLabel.trim());
  const inStage = stageEntry ? daysSince(stageEntry.iso) : null;

  return (
    <div style={{ display: "flex", alignItems: "center", gap: "8px 12px", flexWrap: "wrap", minWidth: 0 }}>
      {score ? (
        <span title={scoredAt ? `Scored ${timeAgo(scoredAt).toLowerCase()}` : undefined} style={{ display: "inline-flex" }}>
          <ScorePill total={score.total} />
        </span>
      ) : (
        <button
          type="button"
          onClick={onRescore}
          disabled={rescoring}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            height: 24,
            padding: "0 10px",
            borderRadius: 999,
            border: "none",
            background: COLORS.brand,
            color: "#fff",
            fontSize: 12,
            fontWeight: 600,
            cursor: rescoring ? "default" : "pointer",
            opacity: rescoring ? 0.7 : 1,
          }}
        >
          {rescoring ? <RefreshCw size={12} className="animate-spin" /> : <Zap size={12} />}
          {rescoring ? "Scoring…" : "Score this deal"}
        </button>
      )}
      <Fact tone={amountNum > 0 ? undefined : "muted"}>{amountNum > 0 ? strong(`${(amountNum / 1000).toFixed(0)}k€`) : "No amount"}</Fact>
      <Sep />
      <Fact tone={!closeLabel ? "muted" : closeDelta !== null && closeDelta > 0 ? "err" : undefined}>
        Close {closeLabel ? strong(closeLabel, closeDelta !== null && closeDelta > 0 ? COLORS.err : COLORS.ink0) : "not set"}
        {closeLabel && closeDelta !== null
          ? closeDelta > 0 ? ` · overdue ${closeDelta}d` : closeDelta === 0 ? " · today" : ` · in ${-closeDelta}d`
          : ""}
      </Fact>
      <Sep />
      <Fact tone={lastReply ? undefined : "err"}>
        {lastReply ? (
          <>Last reply {strong(timeAgo(lastReply.lastInboundAt).toLowerCase())} · {(lastReply.name || lastReply.email).split(" ")[0]}</>
        ) : (
          `No reply in ${threading.windowDays} days`
        )}
      </Fact>
      <Sep />
      <Fact>
        {age !== null ? strong(`${age} d`) : "-"}
        {inStage !== null ? ` · ${inStage} in stage` : ""}
      </Fact>
      {trailing && <div style={{ marginLeft: "auto", minWidth: 0 }}>{trailing}</div>}
    </div>
  );
}

// ─── Carte BANT ─────────────────────────────────────────────────────────────

const LEVEL_TONE: Record<BantLevel, { fg: string; bg: string }> = {
  strong: { fg: "#15803d", bg: "#dcfce7" },
  partial: { fg: "#c2410c", bg: "#fff7ed" },
  weak: { fg: "#b91c1c", bg: "#fef2f2" },
};

const EVIDENCE_TONE: Record<CriterionEvidence, { fg: string; bg: string }> = {
  confirmed: { fg: "#166534", bg: "#dcfce7" },
  stated: { fg: "#9a3412", bg: "#fff7ed" },
  assumed: { fg: "#b91c1c", bg: "#fef2f2" },
  unknown: { fg: "#52525b", bg: "#f1f1f4" },
};

function EvidenceChip({ evidence, credit }: { evidence: CriterionEvidence; credit: number }) {
  const tone = EVIDENCE_TONE[evidence];
  return (
    <span
      title={evidence === "stated" ? "Said by the prospect, not validated: credit set by how firmly and precisely they said it" : undefined}
      style={{ justifySelf: "start", padding: "2px 8px", borderRadius: 999, fontSize: 11.5, fontWeight: 600, background: tone.bg, color: tone.fg, whiteSpace: "nowrap" }}
    >
      {criterionEvidenceText({ evidence, credit })}
    </span>
  );
}

const fmtPoints = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

const CRITERIA_GRID = "minmax(120px, 150px) 104px 52px minmax(0, 1.4fr) minmax(0, 1fr)";

function CriteriaTable({ rows }: { rows: { key: string; label: string; evidence: CriterionEvidence; credit: number; points: string | null; entry: KunaEntry | null }[] }) {
  const th: React.CSSProperties = { fontSize: 11, fontWeight: 600, color: COLORS.ink3, textTransform: "uppercase", letterSpacing: "0.04em" };
  return (
    <div style={{ border: `1px solid ${COLORS.line}`, borderRadius: 10, overflowX: "auto" }}>
      <div style={{ minWidth: 640 }}>
        <div style={{ display: "grid", gridTemplateColumns: CRITERIA_GRID, gap: 12, padding: "8px 14px", background: COLORS.bgSoft }}>
          <span style={th}>Criterion</span>
          <span style={th}>Evidence</span>
          <span style={th}>Points</span>
          <span style={th}>What we know</span>
          <span style={th}>Next action</span>
        </div>
        {rows.map((r) => (
          <div key={r.key} style={{ display: "grid", gridTemplateColumns: CRITERIA_GRID, gap: 12, padding: "10px 14px", borderTop: `1px solid ${COLORS.line}`, fontSize: 12.5, alignItems: "start" }}>
            <span style={{ fontWeight: 600, color: COLORS.ink0 }}>{r.label}</span>
            <EvidenceChip evidence={r.evidence} credit={r.credit} />
            <span style={{ fontWeight: 600, color: COLORS.ink0, fontVariantNumeric: "tabular-nums" }}>{r.points ?? "-"}</span>
            <span style={{ color: COLORS.ink1, lineHeight: 1.45 }}>
              {r.entry?.evidence || "No signal."}
              {r.entry?.source ? <span style={{ color: COLORS.ink3 }}> · {r.entry.source}</span> : null}
            </span>
            <span style={{ color: COLORS.ink2, lineHeight: 1.45 }}>{r.entry?.action || "-"}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function BandLadder({ total }: { total: number }) {
  const band = scoreBadge(total).band;
  const seg = (from: number, to: number, bg: string) => <span style={{ width: `${to - from}%`, background: bg }} />;
  const label = (text: string, active: boolean) => (
    <span style={{ color: active ? scoreBadge(total).text : COLORS.ink3, fontWeight: active ? 600 : 400, whiteSpace: "nowrap" }}>{text}</span>
  );
  return (
    <div style={{ width: 340, maxWidth: "100%" }} aria-label={`Score ${total} out of 100, ${SCORE_BAND_DISPLAY[band]}`}>
      <div style={{ position: "relative" }}>
        <div style={{ display: "flex", height: 8, borderRadius: 4, overflow: "hidden" }}>
          {seg(0, SCORE_THRESHOLDS.medium, "#fde2e2")}
          {seg(SCORE_THRESHOLDS.medium, SCORE_THRESHOLDS.high, "#ffedd5")}
          {seg(SCORE_THRESHOLDS.high, SCORE_THRESHOLDS.qualified, "#ecfccb")}
          {seg(SCORE_THRESHOLDS.qualified, 100, "#dcfce7")}
        </div>
        <span
          aria-hidden="true"
          style={{ position: "absolute", top: -4, left: `${Math.max(0, Math.min(100, total))}%`, width: 3, height: 16, marginLeft: -1.5, borderRadius: 2, background: COLORS.ink0 }}
        />
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "40fr 20fr 20fr 20fr", marginTop: 6, fontSize: 11 }}>
        {label("Low", band === "low")}
        {label(`Medium ${SCORE_THRESHOLDS.medium}`, band === "medium")}
        {label(`High ${SCORE_THRESHOLDS.high}`, band === "high")}
        {label(`Qualified ${SCORE_THRESHOLDS.qualified}`, band === "qualified")}
      </div>
    </div>
  );
}

const kunaLabelOf = (key: string) => KUNA_DIMENSIONS.find((d) => d.key === key)?.label ?? key;

// Critères KUNA évalués à chaque scoring mais volontairement hors BANT
// (affichés pour info, ils ne comptent pas dans les 100 points).
const UNSCORED_TITLE = "Other criteria (not in the score)";

/** "just now", "12 min ago", "today at 14:32", "yesterday at 09:10", "27 Nov at 14:32". */
function formatScoredAt(iso: string): string {
  const d = new Date(iso);
  const t = d.getTime();
  if (!Number.isFinite(t)) return "";
  const mins = Math.floor((Date.now() - t) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const dayDiff = Math.round((startOfToday.getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 864e5);
  if (dayDiff <= 0) return `today at ${time}`;
  if (dayDiff === 1) return `yesterday at ${time}`;
  const sameYear = d.getFullYear() === startOfToday.getFullYear();
  const date = d.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) });
  return `${date} at ${time} (${dayDiff}d ago)`;
}

/**
 * Score de qualification BANT : 4 lettres sur 25 calculées depuis le KUNA,
 * dépliables critère par critère (le KUNA complet vit ici : plus de carte KUNA
 * ni de Path to close). Le total affiché en tête de fiche est le score en
 * service ; s'il diffère du calcul courant (carte synchronisée, ancien modèle),
 * la carte le dit.
 */
export function DealBantCard({
  score,
  kuna,
  reasoning,
  scoredAt,
  onRescore,
  rescoring,
}: {
  score: DealScore | null;
  kuna: KunaEntry[] | null;
  reasoning: string | null;
  scoredAt: string | null;
  onRescore: () => void;
  rescoring: boolean;
}) {
  const [open, setOpen] = React.useState<Set<string>>(new Set());
  // Recalcul chaque minute pour que "12 min ago" reste juste fiche ouverte.
  const [, setTick] = React.useState(0);
  React.useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);
  const [showAll, setShowAll] = React.useState(false);

  const alerts = (reasoning ?? "").split("\n").filter((l) => l.startsWith("⚠")).map((l) => l.replace(/^⚠\s*/, ""));

  if (!kuna) {
    return (
      <Card padding={20} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <span style={{ fontSize: 15, fontWeight: 600, color: COLORS.ink0 }}>Qualification score (BANT) not computed yet</span>
        <span style={{ fontSize: 13, color: COLORS.ink2, lineHeight: 1.5 }}>
          Rescore this deal to read the budget, decision date, Economic Buyer, champion and the other criteria from the exchanges.
        </span>
        <button
          type="button"
          onClick={onRescore}
          disabled={rescoring}
          style={{
            alignSelf: "flex-start",
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: "8px 14px",
            borderRadius: 8,
            border: "none",
            background: COLORS.ink0,
            color: "#fff",
            fontSize: 13,
            fontWeight: 600,
            cursor: rescoring ? "default" : "pointer",
            opacity: rescoring ? 0.7 : 1,
          }}
        >
          {rescoring ? <RefreshCw size={13} className="animate-spin" /> : <Zap size={13} />}
          {rescoring ? "Scoring…" : "Rescore"}
        </button>
      </Card>
    );
  }

  const bant = computeBantScore(kuna);
  const gap = nextBandGap(kuna);
  const storedIsBant = !!score && isBantComponents(score.components);
  const notes = new Map((storedIsBant ? score!.components : []).filter((c) => c.key && c.note).map((c) => [c.key as string, c.note as string]));
  const inServiceDiffers = !!score && (!storedIsBant || score.total !== bant.total);
  const allOpen = showAll;
  const isOpen = (key: string) => allOpen || open.has(key);
  const toggle = (key: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const unscored = BANT_UNSCORED_KEYS.map((key) => {
    const entry = kuna.find((e) => e.key === key) ?? null;
    return { key, label: kunaLabelOf(key), evidence: criterionEvidence(entry), credit: criterionCredit(entry), points: null, entry };
  });

  return (
    <Card padding={20}>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 20, flexWrap: "wrap" }}>
          <div style={{ minWidth: 0, flex: "1 1 320px" }}>
            <BlockTitle
              title="Qualification score (BANT)"
              subtitle={`Each letter is out of 25, computed from the evidence on its criteria. ${SCORE_THRESHOLDS.qualified}+ moves the card to the Sales pipeline.`}
            />
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              aria-expanded={showAll}
              style={{ marginTop: 8, padding: 0, border: "none", background: "transparent", fontSize: 12.5, fontWeight: 600, color: COLORS.brand, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4 }}
            >
              {showAll ? "Hide the criteria" : `Show all ${KUNA_DIMENSIONS.length} criteria (KUNA)`}
              <ChevronDown size={13} style={{ transform: showAll ? "rotate(180deg)" : "none", transition: "transform 0.15s" }} />
            </button>
          </div>
          <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 8, maxWidth: "100%" }}>
            <BandLadder total={bant.total} />
            <span
              title={scoredAt ? new Date(scoredAt).toLocaleString("en-GB", { dateStyle: "full", timeStyle: "short" }) : undefined}
              style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11.5, color: COLORS.ink3, whiteSpace: "nowrap" }}
            >
              <Clock size={12} />
              {rescoring ? "Rescoring…" : scoredAt ? <>Last scored {strong(formatScoredAt(scoredAt), COLORS.ink1)}</> : "Last scoring date unknown"}
            </span>
          </div>
        </div>

        {inServiceDiffers && (
          <p style={{ margin: 0, padding: "8px 12px", borderRadius: 8, background: COLORS.bgSoft, border: `1px solid ${COLORS.line}`, fontSize: 12, lineHeight: 1.5, color: COLORS.ink2 }}>
            Score in service: {strong(String(score!.total))}
            {storedIsBant ? "" : " (previous scoring model)"}. The BANT score below ({bant.total}) applies at the next scored call
            {storedIsBant ? ", as this card is synced with HubSpot" : " or rescore"}.
          </p>
        )}

        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          {bant.pillars.map((p) => {
            const tone = LEVEL_TONE[p.level];
            const expanded = isOpen(p.key);
            const note = notes.get(p.key) || p.criteria.map((c) => `${c.label} ${criterionEvidenceText(c).toLowerCase()}`).join(", ");
            return (
              <div key={p.key}>
                <button
                  type="button"
                  onClick={() => toggle(p.key)}
                  aria-expanded={expanded}
                  style={{
                    display: "grid",
                    gridTemplateColumns: "32px minmax(80px, 120px) minmax(0, 1fr) minmax(80px, 180px) 48px 16px",
                    alignItems: "center",
                    gap: 14,
                    width: "100%",
                    padding: "9px 8px",
                    border: "none",
                    borderRadius: 10,
                    background: expanded ? COLORS.bgSoft : "transparent",
                    textAlign: "left",
                    font: "inherit",
                    color: "inherit",
                    cursor: "pointer",
                  }}
                >
                  <span style={{ width: 32, height: 32, borderRadius: 8, background: tone.bg, color: tone.fg, fontWeight: 700, fontSize: 15, display: "flex", alignItems: "center", justifyContent: "center" }}>
                    {p.letter}
                  </span>
                  <span style={{ fontSize: 13.5, fontWeight: 600, color: COLORS.ink0 }}>{p.label}</span>
                  <span style={{ fontSize: 12.5, color: COLORS.ink1, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={note}>
                    {note}
                  </span>
                  <span style={{ height: 6, borderRadius: 3, background: COLORS.line, overflow: "hidden", display: "block" }}>
                    <span style={{ display: "block", height: 6, width: `${(p.earned / p.max) * 100}%`, background: tone.fg, borderRadius: 3 }} />
                  </span>
                  <span style={{ fontSize: 13, fontWeight: 600, textAlign: "right", color: COLORS.ink0, fontVariantNumeric: "tabular-nums" }}>
                    {p.earned}/{p.max}
                  </span>
                  <ChevronDown size={14} color={COLORS.ink3} style={{ transform: expanded ? "rotate(180deg)" : "none", transition: "transform 0.15s" }} />
                </button>
                {expanded && (
                  <div style={{ margin: "4px 0 10px 54px" }}>
                    <CriteriaTable
                      rows={p.criteria.map((c) => ({ key: c.key, label: c.label, evidence: c.evidence, credit: c.credit, points: `${fmtPoints(c.points)}/${c.weight}`, entry: c.entry }))}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Critères hors BANT : seulement dans la vue dépliée des 10 critères. */}
        {showAll && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: COLORS.ink1 }}>{UNSCORED_TITLE}</span>
            <CriteriaTable rows={unscored} />
          </div>
        )}

        {gap.target && gap.threshold !== null && gap.steps.length > 0 && (
          <div style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "10px 14px", borderRadius: 10, background: COLORS.brandTintSoft, border: `1px solid ${COLORS.brandTint}`, fontSize: 13, color: COLORS.ink0 }}>
            <Target size={16} color={COLORS.brand} style={{ flexShrink: 0, marginTop: 1 }} />
            <span>
              {strong(`To reach ${SCORE_BAND_DISPLAY[gap.target]} (${gap.threshold}):`)}{" "}
              {gap.steps.map((st) => `${CRITERION_GOALS.en[st.key] ?? st.label} (+${st.gain})`).join(", ")}
              {gap.reaches ? "" : ", and more"}
            </span>
          </div>
        )}
        {bant.capped && (
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: COLORS.ink2 }}>
            <Lock size={14} color={COLORS.ink3} />
            Capped at {SCORE_THRESHOLDS.qualified - 1}: no letter may be under {BANT_LOCK_MIN}/25 to reach Qualified opportunity.
          </div>
        )}
        {alerts.map((a, i) => (
          <div key={i} style={{ display: "flex", alignItems: "flex-start", gap: 10, fontSize: 12.5, color: COLORS.ink1, lineHeight: 1.5 }}>
            <AlertTriangle size={15} color={COLORS.warn} style={{ flexShrink: 0, marginTop: 1 }} />
            <span>CRM alert: {a}</span>
          </div>
        ))}

        <p style={{ margin: 0, fontSize: 11, lineHeight: 1.5, color: COLORS.ink3 }}>
          Confirmed by the prospect = full points · Stated by the prospect, not validated = {KUNA_CONFIDENCE.min} to {KUNA_CONFIDENCE.max}% of the points, depending on how firmly and precisely they said it (tone, figures, who said it, confirmed by others) · Assumed by us or unknown = 0 · No {SCORE_THRESHOLDS.qualified} while a letter is under {BANT_LOCK_MIN}/25. Competition, executive sponsor and threading are shown, not scored.
        </p>
      </div>
    </Card>
  );
}

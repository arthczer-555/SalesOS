"use client";

import * as React from "react";
import Link from "next/link";
import useSWR from "swr";
import { ArrowRight } from "lucide-react";
import { COLORS, meetingKindBadgeStyle, scoreToColor } from "@/lib/design/tokens";
import { Card } from "@/components/ui/card";
import { SectionHeader } from "@/components/ui/section-header";
import type { AccountMeeting, AccountMeetingsResult } from "@/lib/deals/account-meetings";
import type { ScoreBand } from "@/lib/deals/bant";

// Fetcher qui lève sur un non-2xx : une erreur s'affiche comme telle, jamais
// comme "aucun meeting".
async function fetcher(url: string): Promise<AccountMeetingsResult> {
  const res = await fetch(url);
  const body = (await res.json().catch(() => ({}))) as AccountMeetingsResult & { error?: string };
  if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body;
}

const COLLAPSED = 6;
const GRID = "62px minmax(0, 1fr) 62px 160px";

const BAND_STYLE: Record<ScoreBand, { fg: string; bg: string }> = {
  qualified: { fg: COLORS.ok, bg: COLORS.okBg },
  high: { fg: COLORS.ok, bg: COLORS.okBg },
  medium: { fg: COLORS.warn, bg: COLORS.warnBg },
  low: { fg: COLORS.ink2, bg: COLORS.bgSoft },
};

const PIPELINE_LABEL: Record<NonNullable<AccountMeeting["dealPipeline"]>, string | null> = {
  prospection: "Prospection",
  sales: "Sales pipeline",
  customer_success: "Customer Success",
  other: null,
};

/**
 * Ce que la bande veut dire selon le pipeline de la carte : en Prospection
 * (Scoping, Opportunity) elle décide de la colonne via le workflow [PIPE] 01,
 * 80+ fait passer la carte dans le pipeline Sales ; en Sales le score est suivi
 * mais ne déplace plus la carte (elle ne redescend jamais).
 */
function bandTooltip(m: AccountMeeting): string {
  const changed = m.scoreChange?.bandChanged ? "This meeting changed the band. " : "";
  if (m.dealPipeline === "sales") return `${changed}Sales pipeline: the score is tracked but no longer moves the card (it never goes back to Prospection).`;
  if (m.dealPipeline === "prospection") return `${changed}Prospection: in Scoping and Opportunity, the band sets the card's column (HubSpot workflow 01); 80+ moves it to the Sales pipeline.`;
  return changed.trim();
}

const dayMonth = (iso: string | null) =>
  iso && !Number.isNaN(Date.parse(iso))
    ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "2-digit", timeZone: "Europe/Paris" })
    : "-";

function Pill({ fg, bg, children, title }: { fg: string; bg: string; children: React.ReactNode; title?: string }) {
  return (
    <span
      title={title}
      style={{ fontSize: 10.5, fontWeight: 600, padding: "2px 7px", borderRadius: 99, color: fg, background: bg, whiteSpace: "nowrap" }}
    >
      {children}
    </span>
  );
}

function ScoreCell({ m }: { m: AccountMeeting }) {
  const s = m.scoreChange;
  if (m.status === "awaiting_manual_deal") {
    return <span style={{ fontSize: 11, color: COLORS.ink3 }}>Not analyzed: no card linked</span>;
  }
  if (!s) {
    return (
      <span style={{ fontSize: 11, color: COLORS.ink4 }} title="Score change not recorded for this meeting (before 30 Nov, or not a prospect deal)">
        -
      </span>
    );
  }
  const deltaColor = s.delta === null || s.delta === 0 ? COLORS.ink3 : s.delta > 0 ? COLORS.ok : COLORS.err;
  const muted = s.status !== "applied";
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 3, opacity: s.status === "rejected" ? 0.55 : 1 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 12.5, fontWeight: 700, color: COLORS.ink0 }}>
        {s.before !== null && (
          <>
            <span style={{ color: COLORS.ink3, fontWeight: 600 }}>{s.before}</span>
            <ArrowRight size={11} color={COLORS.ink4} />
          </>
        )}
        <span>{s.after}</span>
        {s.delta !== null && (
          <span style={{ fontSize: 11, fontWeight: 700, color: deltaColor }}>
            {s.delta > 0 ? `+${s.delta}` : s.delta === 0 ? "=" : s.delta}
          </span>
        )}
      </div>
      <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
        <Pill {...BAND_STYLE[s.band]} title={bandTooltip(m)}>
          {s.bandChanged ? "↑↓ " : ""}
          {s.bandLabel}
        </Pill>
        {muted && (
          <span style={{ fontSize: 10, color: s.status === "pending" ? COLORS.warn : COLORS.ink3 }}>
            {s.status === "pending" ? "awaiting confirmation" : "not this deal"}
          </span>
        )}
      </div>
    </div>
  );
}

function MeetingRow({ m, currentDealId }: { m: AccountMeeting; currentDealId: string }) {
  const kindStyle = meetingKindBadgeStyle(m.kind);
  const coach = scoreToColor(m.coachingScore, 10);
  const otherDeal = m.dealId && m.dealId !== currentDealId;
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: GRID,
        gap: 10,
        alignItems: "center",
        padding: "9px 0",
        borderTop: `1px solid ${COLORS.line}`,
      }}
    >
      <span style={{ fontSize: 11.5, color: COLORS.ink2, fontVariantNumeric: "tabular-nums" }}>{dayMonth(m.startedAt)}</span>
      <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 3 }}>
        <Link
          href={`/sales-coach?id=${m.id}`}
          title={m.recapSummary ?? m.title ?? undefined}
          style={{ fontSize: 12.5, fontWeight: 600, color: COLORS.ink0, textDecoration: "none", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
        >
          {m.title ?? "Untitled meeting"}
        </Link>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 5, alignItems: "center", fontSize: 10.5, color: COLORS.ink3 }}>
          {m.kindLabel && <Pill fg={kindStyle.fg} bg={kindStyle.bg}>{m.kindLabel}</Pill>}
          {m.audience === "client" && <Pill fg={COLORS.info} bg={COLORS.infoBg}>Client</Pill>}
          {m.dealPipeline && PIPELINE_LABEL[m.dealPipeline] && (
            <span title="Pipeline of the card this meeting is linked to, today">{PIPELINE_LABEL[m.dealPipeline]}</span>
          )}
          {otherDeal && (
            <span title="Meeting linked to another card of this account">
              on {m.dealName ?? `deal ${m.dealId}`}
              {m.dealClosed ? " (closed)" : ""}
            </span>
          )}
          {m.matchLabel && <span title="How the meeting was linked to its card">· {m.matchLabel}</span>}
        </div>
      </div>
      <div style={{ display: "flex", justifyContent: "center" }}>
        {m.coachingScore !== null ? (
          <Pill fg={coach.fg} bg={coach.bg} title="Coaching score of the meeting">
            {m.coachingScore.toFixed(1)}/10
          </Pill>
        ) : (
          <span style={{ fontSize: 11, color: COLORS.ink4 }}>-</span>
        )}
      </div>
      <ScoreCell m={m} />
    </div>
  );
}

/**
 * Tous les meetings Claap analysés sur le compte du deal (toutes ses cartes),
 * avec la note de coaching, ce que chaque meeting a changé au score du deal et
 * la bande obtenue. Même lib que l'outil CoachelloAI get_account_meetings.
 */
export function DealAccountMeetings({ dealId }: { dealId: string }) {
  const { data, error, isLoading } = useSWR<AccountMeetingsResult>(`/api/deals/account-meetings?dealId=${encodeURIComponent(dealId)}`, fetcher, {
    revalidateOnFocus: false,
  });
  const [expanded, setExpanded] = React.useState(false);

  const header = (count: number | null) => (
    <SectionHeader
      title={count === null ? "Meetings on this account" : `Meetings on this account (${count})`}
      right={data?.companyName ? <span style={{ fontSize: 11, color: COLORS.ink3, fontWeight: 500 }}>{data.companyName}</span> : undefined}
    />
  );

  if (isLoading) {
    return (
      <Card padding={16}>
        {header(null)}
        <div style={{ fontSize: 12, color: COLORS.ink3 }}>Loading meetings…</div>
      </Card>
    );
  }
  if (error) {
    return (
      <Card padding={16}>
        {header(null)}
        <div style={{ fontSize: 12, color: COLORS.err }}>Could not load the meetings of this account: {error instanceof Error ? error.message : "error"}</div>
      </Card>
    );
  }
  const meetings = data?.meetings ?? [];
  if (!meetings.length) {
    return (
      <Card padding={16}>
        {header(0)}
        <div style={{ fontSize: 12, color: COLORS.ink3, fontStyle: "italic" }}>No Claap meeting analyzed on this account yet.</div>
      </Card>
    );
  }
  const shown = expanded ? meetings : meetings.slice(0, COLLAPSED);
  return (
    <Card padding={16}>
      {header(meetings.length)}
      <div>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: GRID,
            gap: 10,
            paddingBottom: 6,
            fontSize: 10,
            fontWeight: 600,
            color: COLORS.ink4,
            textTransform: "uppercase",
            letterSpacing: "0.04em",
          }}
        >
          <span>Date</span>
          <span>Meeting</span>
          <span style={{ textAlign: "center" }}>Coaching</span>
          <span style={{ textAlign: "right" }}>Deal score after</span>
        </div>
        {shown.map((m) => (
          <MeetingRow key={m.id} m={m} currentDealId={dealId} />
        ))}
      </div>
      {meetings.length > COLLAPSED && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          style={{ marginTop: 8, fontSize: 11.5, fontWeight: 600, color: COLORS.brand, background: "none", border: "none", padding: 0, cursor: "pointer" }}
        >
          {expanded ? "Show less" : `Show all ${meetings.length} meetings`}
        </button>
      )}
      <div style={{ marginTop: 8, fontSize: 10.5, color: COLORS.ink4 }}>
        Claap meetings analyzed by the Sales Coach. Score change per meeting is recorded since 30 Nov 2026.
      </div>
    </Card>
  );
}

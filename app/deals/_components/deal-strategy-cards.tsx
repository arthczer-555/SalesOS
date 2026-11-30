"use client";

import * as React from "react";
import { COLORS } from "@/lib/design/tokens";
import { Card } from "@/components/ui/card";
import {
  COMMITTEE_ROLES,
  retroplan,
  TARGET_THREADS,
  threadsLevel,
  type CommitteeStatus,
  type DealCommittee,
  type DealThreading,
} from "@/lib/deals/kuna";
import type { Stage } from "../_helpers";
import { timeAgo } from "../_helpers";
import { BlockTitle, LEVEL_STYLE } from "./kuna-ui";

const GO_LIVE_QUESTION =
  "“If everything goes well on our side, when would you like your first employees to have access to Coachello?”";

const COMMITTEE_STATUS_LABEL: Record<CommitteeStatus, string> = {
  talked: "talked",
  known: "known, never met",
  unknown: "not identified",
};

function StatusDot({ status, danger }: { status: CommitteeStatus; danger?: boolean }) {
  const base: React.CSSProperties = { width: 12, height: 12, borderRadius: "50%", flexShrink: 0, boxSizing: "border-box", marginTop: 3 };
  if (danger) return <span aria-hidden="true" style={{ ...base, background: "#b91c1c" }} />;
  if (status === "talked") return <span aria-hidden="true" style={{ ...base, background: "#16a34a" }} />;
  if (status === "known") return <span aria-hidden="true" style={{ ...base, background: "#fff", border: "3px solid #f59e0b" }} />;
  return <span aria-hidden="true" style={{ ...base, background: "#fff", border: "2px dashed #dc2626" }} />;
}

// ─── Buying committee (+ threading) ────────────────────────────────────────
// Le threading (contacts actifs sur 30 jours) vit dans la carte du committee :
// une pastille "n/3 active contacts" en tête et la liste des actifs en pied.

function ThreadingPill({ count }: { count: number }) {
  const level = threadsLevel(count);
  const tone = LEVEL_STYLE[level];
  return (
    <span
      title={`Active = wrote an email or joined a meeting in the last 30 days. A deal needs ${TARGET_THREADS}, one of them close to the Economic Buyer.`}
      style={{
        display: "inline-flex",
        alignItems: "center",
        height: 22,
        padding: "0 9px",
        borderRadius: 999,
        fontSize: 12,
        fontWeight: 600,
        whiteSpace: "nowrap",
        background: level === "missing" ? COLORS.errBg : tone.tileBg,
        color: level === "missing" ? "#b91c1c" : tone.text,
      }}
    >
      {count}/{TARGET_THREADS} active contacts
    </span>
  );
}

export function DealCommitteeCard({ committee, threading }: { committee: DealCommittee | null; threading: DealThreading }) {
  const byRole = new Map((committee?.members ?? []).map((m) => [m.role, m]));
  const count = threading.active.length;
  return (
    <Card padding={20}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <BlockTitle title="Buying committee" subtitle="From HubSpot contacts, emails and Claap meetings" right={<ThreadingPill count={count} />} />
        {committee ? (
          COMMITTEE_ROLES.map((r) => {
            const m = byRole.get(r.key);
            const status = m?.status ?? "unknown";
            const danger = r.key === "gatekeeper" && committee.championIsGatekeeper;
            return (
              <div key={r.key} style={{ display: "flex", gap: 12, alignItems: "flex-start", paddingTop: 12, borderTop: `1px solid ${COLORS.line}` }}>
                <StatusDot status={status} danger={danger} />
                <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                  <span style={{ fontSize: 11, color: COLORS.ink3 }}>{r.label}</span>
                  <span style={{ fontSize: 13, fontWeight: 600, color: m?.name ? COLORS.ink0 : COLORS.ink3 }}>
                    {m?.name ?? "Not identified"}
                  </span>
                  <span style={{ fontSize: 12, color: COLORS.ink2 }}>
                    {[m?.title, danger ? "also the champion" : committeeStatusLabel(status, !!m?.name)].filter(Boolean).join(" · ")}
                  </span>
                </div>
              </div>
            );
          })
        ) : (
          <p style={{ margin: 0, fontSize: 13, color: COLORS.ink2 }}>Rescore this deal to map the buying committee.</p>
        )}
        {committee?.championIsGatekeeper && (
          <p style={{ margin: "2px 0 0", padding: "9px 11px", borderRadius: 8, background: COLORS.errBg, fontSize: 12, lineHeight: 1.5, color: "#991b1b" }}>
            The champion also controls access to the Economic Buyer. Test them: can they set up a call with the EB?
          </p>
        )}
        <div style={{ paddingTop: 12, borderTop: `1px solid ${COLORS.line}`, display: "flex", flexDirection: "column", gap: 6 }}>
          <span style={{ fontSize: 11, color: COLORS.ink3 }}>Active in the last {threading.windowDays} days (not scored)</span>
          {count > 0 ? (
            threading.active.slice(0, 6).map((a) => (
              <div key={a.email} style={{ display: "flex", justifyContent: "space-between", gap: 12, fontSize: 12.5 }}>
                <span style={{ fontWeight: 600, color: COLORS.ink0, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={a.email}>
                  {a.name || a.email}
                </span>
                <span style={{ color: COLORS.ink2, flexShrink: 0 }}>
                  {a.via === "meeting" ? "meeting" : "email"} {timeAgo(a.lastInboundAt).toLowerCase()}
                </span>
              </div>
            ))
          ) : (
            <span style={{ fontSize: 12.5, color: COLORS.ink2 }}>No reply from the prospect logged in the last {threading.windowDays} days.</span>
          )}
        </div>
      </div>
    </Card>
  );
}

function committeeStatusLabel(status: CommitteeStatus, hasName: boolean): string | null {
  if (!hasName) return null;
  // Nom avancé par l'IA mais rôle incertain.
  if (status === "unknown") return "not confirmed";
  return COMMITTEE_STATUS_LABEL[status];
}

// ─── Retroplanning ─────────────────────────────────────────────────────────

export function DealRetroplanningCard({ goLiveDate }: { goLiveDate: string | null }) {
  const fmt = (iso: string) =>
    new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });

  if (!goLiveDate) {
    return (
      <Card padding={20}>
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <BlockTitle title="Retroplanning" subtitle="Built backwards from the go-live date" />
          <p style={{ margin: 0, fontSize: 13, fontWeight: 600, color: COLORS.ink0 }}>No go-live date from the prospect yet.</p>
          <p style={{ margin: 0, padding: "10px 12px", borderRadius: 8, background: COLORS.bgSoft, fontSize: 12, lineHeight: 1.5, color: COLORS.ink1 }}>
            Ask: {GO_LIVE_QUESTION} A date can be retroplanned. &ldquo;Maybe 2027&rdquo; is a deal without a deadline.
          </p>
        </div>
      </Card>
    );
  }

  const milestones = retroplan(goLiveDate);
  return (
    <Card padding={20}>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <BlockTitle title="Retroplanning" subtitle={`Suggested, backwards from a go-live on ${fmt(goLiveDate)}`} />
        <div style={{ display: "flex", flexDirection: "column" }}>
          {milestones.map((m) => (
            <div key={m.label} style={{ display: "flex", gap: 12, padding: "6px 0", opacity: m.past && m.kind !== "target" ? 0.55 : 1 }}>
              <span style={{ flexShrink: 0, width: 50, fontSize: 12, color: COLORS.ink1, paddingTop: 1, fontVariantNumeric: "tabular-nums" }}>
                {fmt(m.date)}
              </span>
              <span
                aria-hidden="true"
                style={{
                  flexShrink: 0,
                  width: 12,
                  height: 12,
                  marginTop: 3,
                  borderRadius: "50%",
                  boxSizing: "border-box",
                  background: "#fff",
                  border: m.kind === "target" ? `2px dashed ${COLORS.brand}` : `2px solid ${m.past ? COLORS.ink4 : COLORS.ink3}`,
                }}
              />
              <div style={{ display: "flex", flexDirection: "column", gap: 1, minWidth: 0 }}>
                <span style={{ fontSize: 13, fontWeight: 600, color: COLORS.ink0 }}>
                  {m.label}
                  {m.past && m.kind !== "target" ? <span style={{ fontWeight: 400, color: COLORS.ink3 }}> · date passed</span> : null}
                </span>
                <span style={{ fontSize: 12, color: COLORS.ink2 }}>{m.note}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}

// ─── Stage stepper ─────────────────────────────────────────────────────────

const shortStage = (label: string) => label.replace(/\s*\(.*?\)\s*/g, " ").replace(/\s+/g, " ").trim();

export function DealStageStepper({ stages, currentStageId, compact = false }: { stages: Stage[]; currentStageId: string; compact?: boolean }) {
  const current = stages.findIndex((s) => s.id === currentStageId);
  if (current < 0) return null;
  if (compact) {
    // En-tête compact : segments seuls (noms au survol), étape courante en clair.
    return (
      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }} aria-label={`Stage ${current + 1} of ${stages.length}: ${stages[current].label}`}>
        <div style={{ display: "flex", gap: 3, flexShrink: 0 }}>
          {stages.map((s, i) => (
            <span
              key={s.id}
              title={s.label}
              style={{ width: 16, height: 5, borderRadius: 3, background: i < current ? COLORS.ink1 : i === current ? COLORS.brand : COLORS.line }}
            />
          ))}
        </div>
        <span style={{ fontSize: 12, fontWeight: 600, color: COLORS.brand, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={stages[current].label}>
          {shortStage(stages[current].label)}
        </span>
        <span style={{ fontSize: 12, color: COLORS.ink3, flexShrink: 0 }}>
          {current + 1}/{stages.length}
        </span>
      </div>
    );
  }
  return (
    <div style={{ display: "flex", gap: 6 }} aria-label={`Stage ${current + 1} of ${stages.length}: ${stages[current].label}`}>
      {stages.map((s, i) => {
        const state = i < current ? "past" : i === current ? "now" : "next";
        return (
          <div key={s.id} title={s.label} style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
            <span
              style={{
                height: 5,
                borderRadius: 3,
                background: state === "past" ? COLORS.ink1 : state === "now" ? COLORS.brand : COLORS.line,
              }}
            />
            <span
              style={{
                fontSize: 11,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
                color: state === "now" ? COLORS.brand : state === "past" ? COLORS.ink1 : COLORS.ink3,
                fontWeight: state === "now" ? 600 : 400,
              }}
            >
              {shortStage(s.label)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

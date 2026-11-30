"use client";

import * as React from "react";
import { Sparkles } from "lucide-react";
import { COLORS } from "@/lib/design/tokens";
import { Card } from "@/components/ui/card";
import type { NextMove } from "@/lib/deals/kuna";

const dayMonth = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/**
 * Bandeau "Next move" en tête de fiche : l'action, son échéance, les étapes et
 * le pourquoi, avec le bouton qui ouvre le chat coach. Un score antérieur au
 * format structuré n'a qu'un texte libre : on l'affiche tel quel.
 */
export function DealNextMove({
  move,
  text,
  onAsk,
}: {
  move: NextMove | null;
  text: string | null;
  onAsk: () => void;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const overdue = !!move?.by && move.by < today;
  return (
    <Card
      padding={16}
      style={{ background: COLORS.ink0, borderColor: COLORS.ink0, display: "flex", flexDirection: "column", gap: 8 }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: "#ff8ab3" }}>Next move</span>
          {move?.by && (
            <span
              style={{
                fontSize: 11,
                fontWeight: 700,
                padding: "3px 8px",
                borderRadius: 99,
                background: overdue ? "#b91c1c" : "rgba(255,255,255,0.12)",
                color: "#fff",
              }}
            >
              {overdue ? `Overdue · ${dayMonth(move.by)}` : `By ${dayMonth(move.by)}`}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onAsk}
          aria-haspopup="dialog"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            padding: "5px 10px",
            borderRadius: 7,
            border: "none",
            background: "#fff",
            color: COLORS.ink0,
            fontSize: 12,
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          <Sparkles size={13} style={{ color: COLORS.brand }} aria-hidden="true" />
          Ask how to proceed
        </button>
      </div>

      {move ? (
        <>
          <p style={{ margin: 0, fontSize: 15, fontWeight: 600, lineHeight: 1.35, color: "#fff" }}>{move.action}</p>
          {move.steps.length > 0 && (
            <ol style={{ margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 3 }}>
              {move.steps.map((step, i) => (
                <li key={i} style={{ display: "flex", gap: 8, fontSize: 13, lineHeight: 1.4, color: "#e4e4e7" }}>
                  <span style={{ flexShrink: 0, width: 14, fontWeight: 700, color: "#ff8ab3", fontVariantNumeric: "tabular-nums" }}>{i + 1}.</span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
          )}
          {move.why && (
            <p style={{ margin: 0, fontSize: 12, lineHeight: 1.45, color: "#a1a1aa" }}>
              <span style={{ fontWeight: 600, color: "#d4d4d8" }}>Why: </span>
              {move.why}
            </p>
          )}
        </>
      ) : (
        <>
          <p style={{ margin: 0, fontSize: 13, fontWeight: 500, lineHeight: 1.45, color: "#fff" }}>{text}</p>
          <span style={{ fontSize: 11, color: "#a1a1aa" }}>Rescore this deal for a step-by-step plan.</span>
        </>
      )}
    </Card>
  );
}

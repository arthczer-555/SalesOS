"use client";

import * as React from "react";
import { scoreBadge } from "@/lib/deal-scoring";
import { COLORS, repAccent } from "@/lib/design/tokens";

// Briques partagées du board Deals (cartes, en-têtes de colonne, liste groupée).

// En-tête de colonne à hauteur fixe : toutes les colonnes (Closed lost comprise)
// démarrent leurs cartes sur la même ligne, quelle que soit la longueur du nom
// d'étape (tronqué sur une ligne, nom complet en infobulle).
export const COLUMN_HEADER_HEIGHT = 40;
export const COLUMN_PAD_TOP = 8;

// Score BANT compact : anneau rempli au prorata, couleur de la bande, chiffre à
// côté. La bande complète ("Opportunity low"…) est dans l'infobulle.
export function DealScoreRing({ score }: { score: number | null | undefined }) {
  const size = 14;
  const stroke = 2.4;
  const r = (size - stroke) / 2;
  const circ = 2 * Math.PI * r;
  const scored = typeof score === "number" && !Number.isNaN(score);
  const badge = scored ? scoreBadge(score) : null;
  const dash = scored ? (circ * Math.max(0, Math.min(100, score))) / 100 : 0;
  return (
    <span
      title={scored ? `BANT score ${score}/100 · ${badge!.label}` : "Not scored yet"}
      style={{ display: "inline-flex", alignItems: "center", gap: 5, flexShrink: 0 }}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={COLORS.lineStrong} strokeWidth={stroke} />
        {scored && dash > 0 && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={badge!.color}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${dash} ${circ - dash}`}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        )}
      </svg>
      <span
        style={{
          fontSize: 12,
          fontWeight: 600,
          color: scored ? badge!.text : COLORS.ink4,
          fontVariantNumeric: "tabular-nums",
        }}
      >
        {scored ? score : "–"}
      </span>
    </span>
  );
}

// Pastille d'initiale du commercial, teinte stable par personne (nom en infobulle).
export function OwnerAvatar({ name, size = 18 }: { name: string; size?: number }) {
  const accent = repAccent(name);
  return (
    <span
      title={name}
      aria-label={name}
      style={{
        width: size,
        height: size,
        flexShrink: 0,
        borderRadius: "50%",
        display: "inline-grid",
        placeItems: "center",
        background: `${accent}1f`,
        color: accent,
        fontSize: 10,
        fontWeight: 700,
      }}
    >
      {name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

// Nom du deal avec le suffixe HubSpot (" - New Deal", " - Renewal"…) en retrait :
// la société ressort, l'info du suffixe reste visible.
export function DealName({ name }: { name: string }) {
  const m = name.match(/^(.+?)\s+-\s+([^-]{1,20})$/);
  if (!m) return <>{name || "Untitled"}</>;
  return (
    <>
      {m[1]}
      <span style={{ color: COLORS.ink4, fontWeight: 500 }}> · {m[2]}</span>
    </>
  );
}

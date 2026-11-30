"use client";

import * as React from "react";
import { COLORS } from "@/lib/design/tokens";
import type { ConditionLevel } from "@/lib/deals/kuna";

// Niveau du threading (pastille du buying committee) : vert = remplie,
// orange = à moitié (2 contacts actifs sur 3), sinon neutre avec pastille rouge.
export const LEVEL_STYLE: Record<ConditionLevel, { solid: string; onSolid: string; tileBg: string; tileBorder: string; text: string }> = {
  met: { solid: "#15803d", onSolid: "#fff", tileBg: "#f0fdf4", tileBorder: "#bbf7d0", text: "#166534" },
  partial: { solid: "#f59e0b", onSolid: "#451a03", tileBg: "#fffbeb", tileBorder: "#fde68a", text: "#92400e" },
  missing: { solid: "#b91c1c", onSolid: "#fff", tileBg: COLORS.bgCard, tileBorder: COLORS.line, text: COLORS.ink1 },
};

// Titre de bloc en casse normale + sous-titre gris (les nouveaux blocs de la
// fiche n'utilisent pas les petits labels en capitales).
export function BlockTitle({
  title,
  subtitle,
  right,
}: {
  title: string;
  subtitle?: React.ReactNode;
  right?: React.ReactNode;
}) {
  return (
    <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
      <div style={{ minWidth: 0 }}>
        <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: COLORS.ink0, letterSpacing: "-0.005em" }}>{title}</h3>
        {subtitle && <p style={{ margin: "4px 0 0", fontSize: 12, color: COLORS.ink2, lineHeight: 1.45 }}>{subtitle}</p>}
      </div>
      {right}
    </div>
  );
}

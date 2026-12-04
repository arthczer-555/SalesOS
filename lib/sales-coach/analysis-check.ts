// Vérification en code d'une analyse Sales Coach après l'appel IA (04/12/2026).
// Module PUR, testé par scripts/test-analysis-check.mts.
//
// Relecture de 9 analyses contre leur transcript (04/12) : 13 citations sur 47
// seulement étaient mot pour mot (recousues entre plusieurs répliques, ou
// inventées), et les horodatages des moments clés étaient faux, totalement
// au-delà d'une heure ("01:06:27" lu comme 1 min 06). L'interface affiche ces
// citations entre guillemets : une phrase que personne n'a dite y est pire
// qu'une case vide. Même règle que les faits HubSpot (call-facts-check.ts) :
//  - "evidence" (axes, MEDDIC) : gardée si elle est dans la transcription,
//    sinon effacée ;
//  - moment clé : gardé si sa citation est dans une prise de parole, avec
//    l'horodatage de cette prise de parole (calculé ici, jamais celui de
//    l'IA) ; sinon retiré ;
//  - type de moment hors liste : ramené à "pivot".

import { normalizeQuote } from "./call-facts-check";
import { parseTimedLines, speakerBlocks, type SpeakerBlock } from "./talk-ratio";
import type { AnySalesCoachAnalysis, AxisScore, KeyMoment, KeyMomentKind } from "@/lib/guides/sales-coach";

const KINDS: ReadonlySet<KeyMomentKind> = new Set(["engagement", "objection", "pivot", "doubt", "next_step", "concession"]);
const MIN_PIECE_CHARS = 8;

// Hésitations que la transcription garde et qu'une citation propre retire.
const FILLERS = new Set(["um", "uh", "uhm", "umm", "erm", "er", "euh", "heu", "hum", "hmm", "mm", "mmm"]);

/**
 * Comparaison sur les mots seuls : ponctuation ignorée ("all about." contre
 * "all about?") et hésitations retirées des deux côtés. Les mots, eux, doivent
 * être les mêmes et dans le même ordre.
 */
const loose = (s: string) =>
  normalizeQuote(s)
    .replace(/[^\p{L}\p{N}']+/gu, " ")
    .split(" ")
    .filter((w) => w && !FILLERS.has(w))
    .join(" ");

/** Morceaux d'une citation coupée par "..." : chacun doit être trouvé, dans le même bloc. */
function pieces(quote: string): string[] {
  return normalizeQuote(quote)
    .split(/\s*(?:\.\.\.|…|\[\.\.\.\])\s*/)
    .map((p) => loose(p))
    .filter((p) => p.length > 0);
}

/** Bloc (prise de parole) qui contient la citation, ou null. */
export function findQuoteBlock(quote: string, blocks: { text: string }[]): number | null {
  const parts = pieces(quote);
  if (!parts.length || parts.every((p) => p.length < MIN_PIECE_CHARS)) return null;
  for (let i = 0; i < blocks.length; i++) {
    const text = ` ${loose(blocks[i].text)} `;
    if (parts.every((p) => text.includes(` ${p} `))) return i;
  }
  return null;
}

export interface AnalysisCheckStats {
  evidence_checked: number;
  evidence_cleared: number;
  moments_checked: number;
  moments_removed: number;
}

function checkAxisGroup(group: Record<string, AxisScore> | undefined, blocks: SpeakerBlock[], stats: AnalysisCheckStats): void {
  if (!group || typeof group !== "object") return;
  for (const axis of Object.values(group)) {
    if (!axis || typeof axis !== "object" || typeof axis.evidence !== "string" || !axis.evidence.trim()) continue;
    stats.evidence_checked++;
    if (findQuoteBlock(axis.evidence, blocks) === null) {
      axis.evidence = "";
      stats.evidence_cleared++;
    }
  }
}

/**
 * Vérifie les citations d'une analyse contre la transcription. Modifie et
 * renvoie l'analyse. Transcription sans lignes horodatées : rien n'est touché
 * (on ne sait pas vérifier).
 */
export function verifyAnalysisQuotes<T extends AnySalesCoachAnalysis>(analysis: T, transcript: string): { analysis: T; stats: AnalysisCheckStats | null } {
  const blocks = speakerBlocks(parseTimedLines(transcript));
  if (blocks.length < 2) return { analysis, stats: null };
  const stats: AnalysisCheckStats = { evidence_checked: 0, evidence_cleared: 0, moments_checked: 0, moments_removed: 0 };

  checkAxisGroup(analysis.axes as unknown as Record<string, AxisScore>, blocks, stats);
  if ("meddic" in analysis) checkAxisGroup(analysis.meddic as unknown as Record<string, AxisScore>, blocks, stats);

  if (Array.isArray(analysis.key_moments)) {
    const kept: KeyMoment[] = [];
    for (const m of analysis.key_moments) {
      if (!m || typeof m !== "object") continue;
      stats.moments_checked++;
      const at = typeof m.quote === "string" ? findQuoteBlock(m.quote, blocks) : null;
      if (at === null) {
        stats.moments_removed++;
        continue;
      }
      kept.push({ ...m, kind: KINDS.has(m.kind) ? m.kind : "pivot", timestamp_seconds: blocks[at].start });
    }
    analysis.key_moments = kept.sort((a, b) => a.timestamp_seconds - b.timestamp_seconds);
  }
  return { analysis, stats };
}

/**
 * Récap Slack : chaque ligne d'une section commence par "- " (format demandé,
 * pas toujours tenu : paragraphes sur Chanel et Safran).
 */
export function normalizeRecapBullets(section: string): string {
  const lines = section
    .replace(/\\n/g, "\n")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.map((l) => (/^[-•*]\s+/.test(l) ? `- ${l.replace(/^[-•*]\s+/, "")}` : `- ${l}`)).join("\n");
}

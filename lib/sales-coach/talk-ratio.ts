import type { TranscriptSegment, TranscriptSpeaker } from "@/lib/claap";
import { speakerSide, type SpeakerContext, type SpeakerSide } from "./call-facts-check";

export type TalkRatioBySpeaker = {
  speakerId: string;
  name: string | null;
  email: string | null;
  seconds: number;
  pct: number;
  isInternal: boolean;
  /** Calcul sur la transcription texte : Coachello, externe ou voix non attribuée. */
  side?: SpeakerSide;
};

/** Prise de parole d'affilée d'une même personne. */
export type Monologue = {
  speaker: string;
  seconds: number;
  /** Début, en secondes depuis le début du meeting. */
  start: number;
};

export type TalkRatio = {
  total_seconds: number;
  internal_pct: number;
  external_pct: number;
  /** Voix que le code n'a pas su attribuer ("speaker_0"...). Absent des anciens calculs. */
  unknown_pct?: number;
  by_speaker: TalkRatioBySpeaker[];
  /** Plus longues prises de parole Coachello d'affilée (2 min et plus), les plus longues d'abord. */
  long_internal_monologues?: Monologue[];
  /** Plus longue prise de parole Coachello d'affilée, même courte. */
  longest_internal_monologue?: Monologue | null;
  source?: "claap_segments" | "transcript_text";
};

// ── Transcription texte horodatée ───────────────────────────────────────────

export interface TimedLine {
  /** Secondes depuis le début du meeting. */
  seconds: number;
  speaker: string;
  text: string;
}

/** Bloc de lignes consécutives d'une même personne. */
export interface SpeakerBlock {
  speaker: string;
  start: number;
  text: string;
  seconds: number;
}

const TIMED_LINE = /^\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s+([^:\n]{1,120}?):\s?(.*)$/;

/**
 * Lignes "MM:SS Nom: texte" ou "HH:MM:SS Nom: texte" de la transcription
 * Claap. Au-delà d'une heure, Claap écrit "01:06:27" : c'est 1 h 06 min 27 s,
 * pas 1 min 06 s.
 */
export function parseTimedLines(transcript: string): TimedLine[] {
  const out: TimedLine[] = [];
  for (const raw of transcript.split(/\r?\n/)) {
    const m = TIMED_LINE.exec(raw);
    if (m) {
      const seconds = Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
      out.push({ seconds, speaker: m[4].trim(), text: m[5].trim() });
    } else if (out.length && raw.trim()) {
      out[out.length - 1].text += ` ${raw.trim()}`;
    }
  }
  return out;
}

const wordCount = (s: string) => s.split(/\s+/).filter(Boolean).length;

/**
 * Durée parlée d'une ligne : l'écart avec la ligne suivante, plafonné par le
 * nombre de mots (un silence ou une pause ne compte pas comme du temps de
 * parole). Dernière ligne : estimée sur les mots seuls.
 */
function lineDurations(lines: TimedLine[]): number[] {
  return lines.map((l, i) => {
    const words = wordCount(l.text);
    const byWords = words / 1.5 + 5;
    const next = lines[i + 1];
    const gap = next ? next.seconds - l.seconds : byWords;
    return Math.max(0, Math.min(gap > 0 ? gap : byWords, byWords));
  });
}

/** Lignes regroupées par prise de parole, avec leur durée. */
export function speakerBlocks(lines: TimedLine[]): SpeakerBlock[] {
  const durations = lineDurations(lines);
  const blocks: SpeakerBlock[] = [];
  lines.forEach((l, i) => {
    const last = blocks[blocks.length - 1];
    if (last && last.speaker === l.speaker) {
      last.text += ` ${l.text}`;
      last.seconds += durations[i];
    } else {
      blocks.push({ speaker: l.speaker, start: l.seconds, text: l.text, seconds: durations[i] });
    }
  });
  return blocks;
}

const LONG_MONOLOGUE_SECONDS = 120;

/**
 * Temps de parole calculé sur la transcription texte (le JSON structuré de
 * Claap n'est presque jamais servi : talk_ratio restait vide sur toutes les
 * analyses). Qui est Coachello : même règle que les faits HubSpot
 * (speakerSide). Null si la transcription n'a pas de lignes horodatées.
 */
export function computeTalkRatioFromText(transcript: string, ctx: SpeakerContext): TalkRatio | null {
  const lines = parseTimedLines(transcript);
  if (lines.length < 2) return null;
  const blocks = speakerBlocks(lines);
  const totals = new Map<string, number>();
  for (const b of blocks) totals.set(b.speaker, (totals.get(b.speaker) ?? 0) + b.seconds);
  const total = [...totals.values()].reduce((a, s) => a + s, 0);
  if (total <= 0) return null;

  const sideOf = new Map<string, SpeakerSide>();
  for (const name of totals.keys()) sideOf.set(name, speakerSide(name, ctx));
  const by_speaker: TalkRatioBySpeaker[] = [...totals.entries()]
    .map(([name, seconds]) => ({
      speakerId: name,
      name,
      email: null,
      seconds: Math.round(seconds),
      pct: Math.round((seconds / total) * 100),
      isInternal: sideOf.get(name) === "internal",
      side: sideOf.get(name),
    }))
    .sort((a, b) => b.seconds - a.seconds);

  const share = (side: SpeakerSide) => Math.round((by_speaker.filter((s) => s.side === side).reduce((a, s) => a + s.seconds, 0) / total) * 100);
  const internalBlocks = blocks
    .filter((b) => sideOf.get(b.speaker) === "internal")
    .map((b) => ({ speaker: b.speaker, seconds: Math.round(b.seconds), start: b.start }))
    .sort((a, b) => b.seconds - a.seconds);

  return {
    total_seconds: Math.round(total),
    internal_pct: share("internal"),
    external_pct: share("external"),
    unknown_pct: share("unknown"),
    by_speaker,
    long_internal_monologues: internalBlocks.filter((b) => b.seconds >= LONG_MONOLOGUE_SECONDS).slice(0, 5),
    longest_internal_monologue: internalBlocks[0] ?? null,
    source: "transcript_text",
  };
}

/**
 * Compute talk ratio from Claap structured transcript.
 *
 * "Internal" = speakers whose email domain matches the recorder's domain
 * (Coachello side). External = the prospect side.
 *
 * Returns null if segments / speakers are missing or unusable.
 */
export function computeTalkRatio(args: {
  segments: TranscriptSegment[];
  speakers: TranscriptSpeaker[];
  recorderEmail: string | null;
}): TalkRatio | null {
  const { segments, speakers, recorderEmail } = args;
  if (!segments || segments.length === 0) return null;

  const recorderDomain = recorderEmail?.split("@")[1]?.toLowerCase() ?? null;

  // Sum durations per speakerId
  const totals = new Map<string, number>();
  let total = 0;
  for (const s of segments) {
    const dur = Math.max(0, s.end - s.start);
    totals.set(s.speakerId, (totals.get(s.speakerId) ?? 0) + dur);
    total += dur;
  }
  if (total === 0) return null;

  const speakerById = new Map(speakers.map((sp) => [sp.speakerId, sp]));

  const by_speaker: TalkRatioBySpeaker[] = Array.from(totals.entries())
    .map(([speakerId, seconds]) => {
      const sp = speakerById.get(speakerId);
      const email = sp?.email ?? null;
      const domain = email?.split("@")[1]?.toLowerCase() ?? null;
      const isInternal = sp?.isRecorder === true || (recorderDomain != null && domain === recorderDomain);
      return {
        speakerId,
        name: sp?.name ?? null,
        email,
        seconds: Math.round(seconds),
        pct: Math.round((seconds / total) * 100),
        isInternal,
      };
    })
    .sort((a, b) => b.seconds - a.seconds);

  const internalSeconds = by_speaker.filter((s) => s.isInternal).reduce((a, s) => a + s.seconds, 0);
  const externalSeconds = total - internalSeconds;

  return {
    total_seconds: Math.round(total),
    internal_pct: Math.round((internalSeconds / total) * 100),
    external_pct: Math.round((externalSeconds / total) * 100),
    by_speaker,
    source: "claap_segments",
  };
}

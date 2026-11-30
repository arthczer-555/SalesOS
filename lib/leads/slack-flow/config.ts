// Réglages de la validation des leads dans le fil Slack.

import { loadCutoverState } from "@/lib/hubspot/cutover";
import { memberBySlackId, type TeamMember } from "@/lib/meetings/roster";
import { testUserSlackId } from "@/lib/meetings/config";
import { LEADS_CHANNEL } from "@/lib/slack/key-channels";
import type { ProposalRow } from "./types";

export { testUserSlackId };

export const LEADS_CHANNEL_ID = LEADS_CHANNEL.id;
export const LEADS_CHANNEL_NAME = LEADS_CHANNEL.name;

export type FlowMode = "off" | "test" | "on";

/** Réglage lead_slack_validation. Illisible = off (échec fermé : rien n'est posté ni créé). */
export async function flowMode(): Promise<FlowMode> {
  try {
    return (await loadCutoverState()).values.lead_slack_validation;
  } catch (e) {
    console.warn("[lead-slack] settings unreadable, flow off:", e instanceof Error ? e.message : e);
    return "off";
  }
}

/**
 * Depuis quand le flux est allumé (dernier passage de off à test ou on) : la
 * maintenance ne reprend que les leads postés après, jamais l'historique.
 */
export async function flowEnabledSince(): Promise<string | null> {
  try {
    const state = await loadCutoverState();
    if (state.values.lead_slack_validation === "off") return null;
    const last = [...state.history].reverse().find((h) => h.key === "lead_slack_validation" && h.from === "off");
    return last?.at ?? null;
  } catch {
    return null;
  }
}

/** Seule personne qui valide en vrai (décision du 30/11) : Quentin, retrouvé par son email dans users. */
export const DEFAULT_VALIDATOR_EMAIL = "quentin@coachello.io";

export function validatorEmail(): string {
  return (process.env.LEAD_VALIDATOR_EMAIL?.trim() || DEFAULT_VALIDATOR_EMAIL).toLowerCase();
}

export function findValidator(roster: TeamMember[]): TeamMember | null {
  const email = validatorEmail();
  return roster.find((m) => (m.email ?? "").toLowerCase() === email) ?? null;
}

/**
 * Qui peut valider cette proposition : Quentin en vrai, la personne qui teste
 * (Arthur) en mode test. Un seul compte, jamais les autres admins.
 */
export async function deciderOf(row: Pick<ProposalRow, "mode">, roster: TeamMember[]): Promise<TeamMember | null> {
  if (row.mode === "test") return memberBySlackId(roster, await testUserSlackId());
  return findValidator(roster);
}

export const REMINDER_AFTER_MS = 24 * 3_600_000;
/** Lecture de secours des fils ouverts : propositions de moins de 14 jours. */
export const THREAD_POLL_MAX_AGE_MS = 14 * 86_400_000;

export function parisBusinessHours(now = new Date()): boolean {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", weekday: "short", hour: "2-digit", hourCycle: "h23" }).formatToParts(now).map((p) => [p.type, p.value]),
  );
  const hour = Number(parts.hour);
  return parts.weekday !== "Sat" && parts.weekday !== "Sun" && hour >= 9 && hour < 18;
}

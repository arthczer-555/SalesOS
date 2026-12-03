// Vérification en code des faits qu'un call donne sur un deal (03/12/2026).
// Module PUR, testé par scripts/test-call-publish.mts.
//
// L'IA propose un fait avec la phrase du prospect. Le code n'accepte que si :
//  1. la phrase est dans la transcription, mot pour mot ;
//  2. elle est dite par un externe nommé (jamais un Coachello, jamais "Speaker 1") ;
//  3. la valeur est permise (liste HubSpot) ou lisible dans la phrase (nombre, date).

import { CALL_FIELD_OPTIONS, isCallField, timelineBucket, type CallField } from "@/lib/hubspot/call-fields";
import { stripEmDashes } from "@/lib/no-em-dash";

// ── Transcription ───────────────────────────────────────────────────────────

export interface Turn {
  speaker: string;
  text: string;
}

const LINE = /^\s*(?:\d{1,2}:)?\d{1,2}:\d{2}\s+([^:\n]{1,120}?):\s?(.*)$/;

/** Transcription texte de Claap ("02:19 Nom: phrase"). Les répliques à la suite d'une même personne sont réunies. */
export function parseTurns(transcript: string): Turn[] {
  const turns: Turn[] = [];
  for (const line of transcript.split(/\r?\n/)) {
    const m = LINE.exec(line);
    const last = turns[turns.length - 1];
    if (m) {
      const speaker = m[1].trim();
      if (last && last.speaker === speaker) last.text += ` ${m[2].trim()}`;
      else turns.push({ speaker, text: m[2].trim() });
    } else if (last && line.trim()) {
      last.text += ` ${line.trim()}`;
    }
  }
  return turns;
}

// ── Qui parle ───────────────────────────────────────────────────────────────

export type SpeakerSide = "external" | "internal" | "unknown";

export interface SpeakerContext {
  /** Noms des utilisateurs CoachelloHQ. */
  internalNames: string[];
  /** Emails Coachello présents (et la personne qui a enregistré). */
  internalEmails: string[];
  externals: { name?: string | null; email?: string | null }[];
}

const tokens = (s: string): string[] =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((t) => t.length >= 2);

const GENERIC = /^(?:speaker|unknown|participant|guest|intervenant|locuteur|invite|inconnu|user|caller|phone|salle|room|meeting)\b/;

export function speakerSide(name: string, ctx: SpeakerContext): SpeakerSide {
  const t = tokens(name);
  if (!t.length) return "unknown";
  const has = (other: string[]) => other.length >= 2 && other.every((x) => t.includes(x));
  if (t.includes("coachello")) return "internal";

  // Nom complet d'un Coachello, d'abord : certain.
  if (ctx.internalNames.some((n) => has(tokens(n)))) return "internal";

  const flat = t.join(" ");
  if (GENERIC.test(flat)) return "unknown";

  // Externe reconnu par son nom ou son email.
  for (const e of ctx.externals) {
    const en = tokens(e.name ?? "");
    const local = tokens((e.email ?? "").split("@")[0] ?? "");
    const common = en.filter((x) => t.includes(x)).length;
    if (common >= 2 || (local.length >= 2 && local.every((x) => t.includes(x)))) return "external";
    if (t.length === 1 && (en.includes(t[0]) || local.includes(t[0]))) {
      // Prénom seul : ambigu si un Coachello présent porte le même.
      const clash = ctx.internalEmails.some((m) => tokens(m.split("@")[0])[0] === t[0]) || ctx.internalNames.some((n) => tokens(n)[0] === t[0]);
      return clash ? "unknown" : "external";
    }
  }

  // Coachello présent, connu par son seul email (leon@coachello.io).
  if (ctx.internalEmails.some((m) => t.includes(tokens(m.split("@")[0])[0] ?? "\u0000"))) return "internal";
  if (t.length === 1) return ctx.internalNames.some((n) => tokens(n)[0] === t[0]) ? "internal" : "unknown";
  return "external";
}

const PRESENCE_MIN_WORDS = 50;

/** Quelqu'un d'autre que Coachello a-t-il vraiment parlé (nommé, ou voix que Claap n'a pas su nommer) ? Plus fiable que la présence de Claap, souvent fausse ou vide. */
export function externalSpoke(turns: Turn[], ctx: SpeakerContext): boolean {
  const count = new Map<string, number>();
  for (const t of turns) count.set(t.speaker, (count.get(t.speaker) ?? 0) + t.text.split(/\s+/).length);
  return [...count].some(([speaker, n]) => n >= PRESENCE_MIN_WORDS && speakerSide(speaker, ctx) !== "internal");
}

// ── La phrase est-elle dans la transcription ? ──────────────────────────────

const QUOTE_MIN_CHARS = 12;

export const normalizeQuote = (s: string): string =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”«»"]/g, "")
    .replace(/[‐-―]/g, "-")
    .replace(/\s+/g, " ")
    .trim();

export type QuoteCheck = { ok: true; speaker: string } | { ok: false; reason: "quote_not_found" | "not_the_prospect" | "unknown_speaker" | "quote_too_short" };

/** Cherche la phrase dans UNE prise de parole. anySpeaker : accepte aussi un Coachello (prochaine étape convenue). */
export function checkQuote(quote: string, turns: Turn[], ctx: SpeakerContext, opts: { anySpeaker?: boolean } = {}): QuoteCheck {
  const q = normalizeQuote(quote).replace(/^[\s.,;:!?-]+|[\s.,;:!?-]+$/g, "");
  if (q.length < QUOTE_MIN_CHARS) return { ok: false, reason: "quote_too_short" };
  let found: SpeakerSide | null = null;
  for (const t of turns) {
    if (!normalizeQuote(t.text).includes(q)) continue;
    const side = speakerSide(t.speaker, ctx);
    if (side === "external" || opts.anySpeaker) return { ok: true, speaker: t.speaker };
    found = found === "internal" ? found : side;
  }
  if (!found) return { ok: false, reason: "quote_not_found" };
  return { ok: false, reason: found === "internal" ? "not_the_prospect" : "unknown_speaker" };
}

// ── Nombres ─────────────────────────────────────────────────────────────────

/** Nombres écrits en chiffres dans une phrase : "20k", "20 000", "20,000", "1.5 million". Années isolées exclues. */
export function numbersIn(text: string): number[] {
  const out: number[] = [];
  const re = /(\d{1,3}(?:[   .,']\d{3})+(?!\d)|\d+(?:[.,]\d+)?)\s*(k\b|k(?=€|\$|£)|mille\b|thousand\b|millions?\b|m(?=€|\$|£))?/gi;
  for (const m of text.matchAll(re)) {
    let raw = m[1];
    const unit = (m[2] ?? "").toLowerCase();
    if (/^\d{1,3}(?:[   .,']\d{3})+$/.test(raw)) raw = raw.replace(/[^\d]/g, "");
    else raw = raw.replace(",", ".");
    let n = Number(raw);
    if (!Number.isFinite(n)) continue;
    if (unit === "k" || unit === "mille" || unit === "thousand") n *= 1_000;
    else if (unit.startsWith("m")) n *= 1_000_000;
    if (!unit && Number.isInteger(n) && n >= 2020 && n <= 2039 && /^\d{4}$/.test(m[1])) continue;
    out.push(n);
  }
  return out;
}

const NUMBER_WORDS: Record<string, number> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, fifty: 50, hundred: 100,
  deux: 2, trois: 3, quatre: 4, cinq: 5, sept: 7, huit: 8, neuf: 9, dix: 10, douze: 12, quinze: 15, vingt: 20, trente: 30, cinquante: 50, cent: 100,
};

/** Nombres en lettres, seulement si la phrase n'a aucun chiffre ("we're looking at four leaders"). */
function wordNumbers(text: string): number[] {
  if (/\d/.test(text)) return [];
  return tokens(text).map((t) => NUMBER_WORDS[t]).filter((n): n is number => n !== undefined);
}

const UNIT_PRICE = /\b(?:par|per|\/)\s*(?:personne|person|user|utilisateur|tete|tête|head|seat|licen[cs]e|coach[ée]{0,2}e?|session|s[ée]ance|heure|hour|mois|month|participant)/i;

const CURRENCY_MARKS: [RegExp, string][] = [
  [/€|\beuros?\b|\beur\b/i, "EUR"],
  [/\$|\bdollars?\b|\busd\b/i, "USD"],
  [/£|\bpounds?\b|\bgbp\b/i, "GBP"],
  [/\bchf\b|\bfrancs? suisses?\b|\bswiss francs?\b/i, "CHF"],
];

export function currencyIn(text: string): string | null {
  const found = CURRENCY_MARKS.filter(([re]) => re.test(text)).map(([, c]) => c);
  return found.length === 1 ? found[0] : null;
}

const TIME_WORD =
  /\d|janvier|f[ée]vrier|mars|avril|juin|juillet|ao[ûu]t|septembre|octobre|novembre|d[ée]cembre|january|february|march|april|\bmay\b|june|july|august|september|october|november|december|\bmai\b|semaine|week|mois|month|trimestre|quarter|semestre|semester|half|\bq[1-4]\b|ann[ée]e|year|demain|tomorrow|rentr[ée]e|printemps|spring|[ée]t[ée]|summer|automne|fall|hiver|winter|no[ëe]l|christmas/i;

// ── Faits ───────────────────────────────────────────────────────────────────

export interface CallFact {
  field: CallField;
  /** Valeur telle qu'écrite dans HubSpot. */
  value: string;
  quote: string;
  speaker: string;
  /** Budget seulement. */
  currency?: string | null;
}

export interface RejectedFact {
  field: string;
  value: string;
  quote: string;
  reason: string;
}

/** Champs texte : leur résumé peut s'appuyer sur plusieurs phrases du prospect. */
const MULTI_QUOTE: ReadonlySet<CallField> = new Set(["needs", "target_population", "tools_they_use", "geographic_scope"]);

const TEXT_MAX: Partial<Record<CallField, number>> = { needs: 220, target_population: 160, tools_they_use: 120, geographic_scope: 120 };

export function cleanText(v: unknown, max: number): string {
  const t = stripEmDashes(typeof v === "string" ? v : "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), max * 0.6)).replace(/[\s,;.:]+$/, "");
}

export interface RawFact {
  field?: unknown;
  value?: unknown;
  quote?: unknown;
  /** Une à trois phrases (champs texte) ; la première seule compte pour un nombre ou une liste. */
  quotes?: unknown;
}

/** Valide une valeur contre sa phrase. Renvoie la valeur HubSpot, ou la raison du refus. */
export function checkValue(field: CallField, rawValue: string, quote: string, meetingAt: string): { value: string; currency?: string | null } | { reason: string } {
  const options = CALL_FIELD_OPTIONS[field];
  if (options) {
    const opt = options[rawValue.trim()];
    return opt ? { value: opt.value } : { reason: "value_not_allowed" };
  }
  if (field === "timeline") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rawValue)) return { reason: "no_date" };
    if (!TIME_WORD.test(quote)) return { reason: "date_not_in_quote" };
    const bucket = timelineBucket(rawValue, meetingAt);
    return bucket ? { value: bucket } : { reason: "date_in_the_past" };
  }
  if (field === "estimated_budget" || field === "estimated_number_of_coachees") {
    const n = Number(rawValue.replace(/[\s  ,']/g, ""));
    if (!Number.isFinite(n) || n <= 0) return { reason: "not_a_number" };
    const digits = numbersIn(quote);
    const all = [...new Set(digits.length || field === "estimated_budget" ? digits : wordNumbers(quote))];
    if (!all.includes(n)) return { reason: "number_not_in_quote" };
    if (all.length > 1) return { reason: "several_numbers" };
    if (field === "estimated_budget") {
      if (UNIT_PRICE.test(quote)) return { reason: "unit_price" };
      return { value: String(n), currency: currencyIn(quote) };
    }
    return Number.isInteger(n) ? { value: String(n) } : { reason: "not_a_number" };
  }
  const text = cleanText(rawValue, TEXT_MAX[field] ?? 160);
  if (field === "tools_they_use" || field === "geographic_scope") {
    // Chaque nom cité doit être dans la phrase (accents et casse ignorés).
    const q = tokens(quote);
    const items = text.split(/,|;|\bet\b|\band\b/i).map((i) => tokens(i)).filter((i) => i.length);
    if (!items.length || !items.every((i) => i.some((w) => w.length >= 4 && q.includes(w)))) return { reason: "name_not_in_quote" };
  }
  return text.length >= 2 ? { value: text } : { reason: "empty" };
}

/** Trie les faits proposés par l'IA : gardés (un par champ) et refusés, avec la raison. */
export function checkFacts(raw: unknown, turns: Turn[], ctx: SpeakerContext, meetingAt: string): { facts: CallFact[]; rejected: RejectedFact[] } {
  const facts: CallFact[] = [];
  const rejected: RejectedFact[] = [];
  if (!Array.isArray(raw)) return { facts, rejected };
  // Deux langues demandées : le champ HubSpot n'en accepte qu'une, on n'en écrit aucune.
  const languages = new Set(raw.filter((r) => (r as RawFact)?.field === "required_languages").map((r) => String((r as RawFact).value)));

  for (const item of raw as RawFact[]) {
    const field = typeof item?.field === "string" ? item.field : "";
    const value = typeof item?.value === "string" ? item.value.trim() : typeof item?.value === "number" ? String(item.value) : "";
    const list = (Array.isArray(item?.quotes) ? item.quotes : [item?.quote]).filter((q): q is string => typeof q === "string" && q.trim() !== "").map((q) => q.trim());
    const quotes = isCallField(field) && MULTI_QUOTE.has(field) ? list.slice(0, 3) : list.slice(0, 1);
    const quote = quotes.join(" [...] ");
    const refuse = (reason: string) => rejected.push({ field, value, quote, reason });
    if (!isCallField(field) || field === "hs_next_step") { refuse("unknown_field"); continue; }
    if (!value) { refuse("empty"); continue; }
    if (field === "required_languages" && languages.size > 1) { refuse("several_languages"); continue; }
    if (facts.some((f) => f.field === field)) { refuse("already_proposed"); continue; }
    const checks = quotes.map((one) => checkQuote(one, turns, ctx));
    const failed = checks.find((c) => !c.ok);
    const q = checks[0];
    if (!q?.ok || failed) { refuse(failed && !failed.ok ? failed.reason : "quote_not_found"); continue; }
    const v = checkValue(field, value, quote, meetingAt);
    if ("reason" in v) { refuse(v.reason); continue; }
    facts.push({ field, value: v.value, quote, speaker: q.speaker, ...(v.currency !== undefined ? { currency: v.currency } : {}) });
  }
  return { facts, rejected };
}

// ── Prochaine étape ─────────────────────────────────────────────────────────

export interface CallNextStep {
  /** Tel qu'écrit dans HubSpot : "15 Dec 2026: ..." ou sans date. */
  value: string;
  quote: string;
  speaker: string;
}

const dayLabel = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${iso}T12:00:00Z`)).replace("Sept", "Sep");

const WEEKDAYS: [RegExp, number][] = [
  [/\b(?:lundi|monday)\b/i, 1], [/\b(?:mardi|tuesday)\b/i, 2], [/\b(?:mercredi|wednesday)\b/i, 3], [/\b(?:jeudi|thursday)\b/i, 4],
  [/\b(?:vendredi|friday)\b/i, 5], [/\b(?:samedi|saturday)\b/i, 6], [/\b(?:dimanche|sunday)\b/i, 0],
];

/** La phrase donne-t-elle vraiment ce jour ? "the next two weeks" ne donne aucune date. */
export function dateInQuote(date: string, quote: string, meetingAt: string): boolean {
  const d = new Date(`${date}T12:00:00Z`);
  const days = Math.round((d.getTime() - Date.parse(`${meetingAt.slice(0, 10)}T12:00:00Z`)) / 864e5);
  if (!Number.isFinite(days) || days < 0 || days > 400) return false;
  // Le quantième est dit : "le 16 après-midi", "January 15th". Ni une heure, ni une durée.
  const day = d.getUTCDate();
  if (new RegExp(`(?<![\\d:.,])${day}(?:st|nd|rd|th|er)?(?![\\d:.,%]|\\s*(?:h\\b|heures?|am\\b|pm\\b|min|jours?|days?|weeks?|semaines?|mois|months?|k\\b|personnes?|people|managers?))`, "i").test(quote)) return true;
  if (days <= 2 && /\b(?:demain|tomorrow)\b/i.test(quote)) return days === 1;
  if (days <= 7 && /(?:end of (?:this|the) week|fin de (?:la )?semaine|avant la fin de la semaine)/i.test(quote)) return d.getUTCDay() === 5;
  if (days <= 13) return WEEKDAYS.some(([re, n]) => re.test(quote) && d.getUTCDay() === n);
  return false;
}

export function checkNextStep(raw: unknown, turns: Turn[], ctx: SpeakerContext, meetingAt: string): CallNextStep | null {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const action = cleanText(o.action, 160);
  const quote = typeof o.quote === "string" ? o.quote.trim() : "";
  if (action.length < 4) return null;
  const q = checkQuote(quote, turns, ctx, { anySpeaker: true });
  if (!q.ok) return null;
  const date = typeof o.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(o.date) ? o.date : null;
  const dateOk = date !== null && dateInQuote(date, quote, meetingAt);
  return { value: dateOk ? `${dayLabel(date)}: ${action}` : action, quote, speaker: q.speaker };
}

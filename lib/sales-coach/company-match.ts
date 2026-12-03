// Le call est-il avec l'entreprise qui donne son nom à la carte ? (décision
// d'Arthur du 03/12/2026 : "si le call est avec Helpline et qu'un deal a Helpline
// dans son nom, GO"). Module PUR, testé par scripts/test-call-publish.mts.
//
// L'entreprise du call se lit dans le titre du meeting et dans le domaine des
// emails externes. Elle doit désigner UNE seule carte ouverte : à égalité, rien.

import { companyFromDealName } from "@/lib/deals/company-name";

const words = (s: string): string[] =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

// Mots qui ne désignent pas une entreprise : formes juridiques, articles, pays, extensions, vocabulaire de carte.
const GENERIC = new Set(
  (
    "group groupe the inc ltd plc sa sas sarl spa ag gmbh llc corp corporation company co holding partners " +
    "les des de la le du et and of via for " +
    "new deal demo tender rfp coaching ai role play roleplay partnership sales enablement " +
    "france europe us usa uk spain italy germany north america international global " +
    "com eu fr io vc net org " +
    "janvier fevrier mars avril mai juin juillet aout septembre octobre novembre decembre 2024 2025 2026 2027"
  ).split(" "),
);

/** Mots distinctifs de l'entreprise d'une carte : "Scania (France) - New Deal" -> ["scania"]. */
export function companyTokens(dealName: string): string[] {
  const base = companyFromDealName(dealName.replace(/\([^)]*\)/g, " ").replace(/[-–]?\s*new deal\s*$/i, "").trim());
  return words(base).filter((w) => !GENERIC.has(w));
}

// Outils de visio : leur nom dans un titre ne dit rien de l'entreprise rencontrée.
const TITLE_NOISE = /\b(?:microsoft teams|ms teams|google meet|zoom|coachello)\b/gi;

export interface CallCompany {
  meetingTitle: string | null;
  /** Emails des participants externes. */
  externalEmails: string[];
}

const PUBLIC_LABELS = new Set(["gmail", "googlemail", "outlook", "hotmail", "yahoo", "icloud", "live", "msn", "proton", "protonmail", "free", "orange", "sfr", "wanadoo", "laposte", "bbox", "aol", "me", "pm", "neuf"]);

/** "patrick@emea.helpline.fr" -> "helpline". */
export function domainLabel(email: string): string | null {
  const host = email.split("@")[1]?.toLowerCase();
  if (!host) return null;
  const parts = host.split(".");
  if (parts.length < 2) return null;
  const twoPart = parts.length >= 3 && /^(?:co|com|org|net|gov|ac)$/.test(parts[parts.length - 2]);
  const label = parts[parts.length - (twoPart ? 3 : 2)] ?? null;
  return label && !PUBLIC_LABELS.has(label) ? label : null;
}

/** Le nom de la carte est-il dans le titre ou dans un domaine du call ? Renvoie sa précision (nombre de mots), 0 sinon. */
export function nameMatchStrength(dealName: string, call: CallCompany): number {
  const name = companyTokens(dealName);
  if (!name.length) return 0;
  const joined = name.join("");
  const labels = call.externalEmails.map(domainLabel).filter((l): l is string => !!l);
  if (joined.length >= 3 && labels.some((l) => l.replace(/[^a-z0-9]/g, "") === joined)) return name.length;

  const title = (call.meetingTitle ?? "").replace(TITLE_NOISE, " ");
  // Nom court (BUT, ESA, SCC...) : seulement le mot écrit en majuscules dans le titre.
  if (joined.length <= 3) {
    return joined.length === 3 && new RegExp(`(?<![\\p{L}\\p{N}])${joined.toUpperCase()}(?![\\p{L}\\p{N}])`, "u").test(title) ? 1 : 0;
  }
  const inTitle = new Set(words(title));
  return name.every((w) => inTitle.has(w)) ? name.length : 0;
}

/** La seule carte dont le nom désigne le mieux l'entreprise du call. null si aucune, ou plusieurs à égalité. */
export function bestNameMatch<T extends { id: string; dealname: string }>(cards: T[], call: CallCompany): T | null {
  let best: T | null = null;
  let strength = 0;
  let tie = false;
  for (const c of cards) {
    if (/^DEMO\b/i.test(c.dealname)) continue;
    const s = nameMatchStrength(c.dealname, call);
    if (!s) continue;
    if (s > strength) [best, strength, tie] = [c, s, false];
    else if (s === strength) tie = true;
  }
  return tie ? null : best;
}

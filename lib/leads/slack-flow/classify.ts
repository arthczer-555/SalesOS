// Tri des posts de #1a-new-incoming-leads, sans IA.
//
// Les formulaires du site arrivent ainsi (webhook "Coachello") :
//   :mailbox_with_mail: *Landing page: Talk-to-expert* :star-struck:
//   *firstName*: Christin
//   *workEmail*: <mailto:...>
//   *howCanWeHelp*: Hi, we are exploring...
// Un formulaire avec un nom ou un message est une vraie demande. Un formulaire
// qui ne porte qu'un email et une page (Case study email form, AI bot gate
// form, Resource Brochure form) est un "email gate" : pas de proposition, il
// reste dans le Lead Manager (décision du 30/11). Un texte libre (post d'un
// collègue) est jugé après l'analyse : un lead seulement si elle y trouve un
// email, un nom ou une société.

export type LeadPostKind = "contact_request" | "email_gate" | "free_text";

export interface LeadPostShape {
  kind: LeadPostKind;
  formTitle: string | null;
  fields: Record<string, string>;
}

const FIELD_LINE = /^\*([A-Za-z][A-Za-z0-9 _-]{0,40})\*\s*:\s?(.*)$/;
const PERSON_KEYS = new Set(["firstname", "lastname", "name", "fullname"]);
const MESSAGE_KEYS = new Set(["howcanwehelp", "message", "comment", "comments", "question", "request", "needs"]);

const normKey = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, "");

export function classifyLeadPost(text: string): LeadPostShape {
  const lines = (text ?? "").split("\n").map((l) => l.replace(/^\s*(?:>|&gt;)\s?/, "").trimEnd());
  const fields: Record<string, string> = {};
  let formTitle: string | null = null;
  let current: string | null = null;
  for (const line of lines) {
    const m = line.match(FIELD_LINE);
    if (m) {
      current = normKey(m[1]);
      fields[current] = m[2].trim();
      continue;
    }
    if (current) {
      // Suite d'un champ sur plusieurs lignes (message du prospect).
      if (line.trim()) fields[current] = `${fields[current]}\n${line.trim()}`.trim();
      continue;
    }
    if (!formTitle && line.trim()) formTitle = line.match(/\*([^*]+)\*/)?.[1]?.trim() ?? null;
  }

  if (Object.keys(fields).length < 2) return { kind: "free_text", formTitle: null, fields: {} };
  const has = (keys: Set<string>) => Object.entries(fields).some(([k, v]) => keys.has(k) && v.trim().length > 0);
  return { kind: has(PERSON_KEYS) || has(MESSAGE_KEYS) ? "contact_request" : "email_gate", formTitle, fields };
}

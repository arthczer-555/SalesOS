// Ce que le code sait d'un meeting, donné aux prompts du coaching et du récap
// (04/12/2026). Relecture de 9 analyses : sans liste des participants ni temps
// de parole, l'IA prenait un partenaire pour Coachello (Safran / GP
// Strategies), prêtait des questions à une personne restée muette (Accenture),
// inventait le temps de parole (faux 4 fois sur 4, toujours en faveur du
// commercial) et se trompait d'année et de jour de la semaine (seule la date
// ISO était donnée). Le bloc ci-dessous fait foi ; le contexte HubSpot et les
// meetings précédents sont encadrés pour ne plus ressortir comme dits pendant
// le call (récap CMA CGM : programme et effectif d'un meeting de juin).

import { speakerSide, type SpeakerContext } from "./call-facts-check";
import type { TalkRatio } from "./talk-ratio";

const PUBLIC_DOMAINS = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "hotmail.fr", "live.com", "yahoo.com", "yahoo.fr", "icloud.com", "me.com", "orange.fr", "free.fr", "wanadoo.fr", "proton.me", "protonmail.com"]);

const domainOf = (email: string | null | undefined) => (email ?? "").split("@")[1]?.toLowerCase().trim() ?? "";

const tokens = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((t) => t.length >= 2);

/** Participant invité qui correspond à un nom de la transcription (nom complet, ou prénom seul sans ambiguïté). */
function participantFor(name: string, participants: { name?: string | null; email?: string | null }[]): { name?: string | null; email?: string | null } | null {
  const t = tokens(name);
  if (!t.length) return null;
  const scored = participants
    .map((p) => {
      const pn = tokens(p.name ?? "");
      const local = tokens((p.email ?? "").split("@")[0] ?? "");
      const common = new Set([...pn, ...local].filter((x) => t.includes(x))).size;
      return { p, common };
    })
    .filter((s) => s.common > 0)
    .sort((a, b) => b.common - a.common);
  if (!scored.length) return null;
  if (scored.length > 1 && scored[0].common === scored[1].common) return null;
  return scored[0].p;
}

/** "jeudi 3 décembre 2026, 16:30 (heure de Paris)" ou l'équivalent anglais. */
export function meetingDateLabel(iso: string | null | undefined): string | null {
  if (!iso || Number.isNaN(Date.parse(iso))) return null;
  const d = new Date(iso);
  const day = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(d);
  const time = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  return `${day}, ${time} (heure de Paris)`;
}

const mmss = (s: number) => {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.round(s % 60);
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
};
const duration = (s: number) => {
  const m = Math.floor(s / 60);
  const sec = Math.round(s % 60);
  return m ? `${m} min ${String(sec).padStart(2, "0")} s` : `${sec} s`;
};

export interface MeetingFactsInput {
  meetingStartedAt: string | null;
  ctx: SpeakerContext;
  participants: { name?: string | null; email?: string | null }[] | null;
  recorderEmail: string | null;
  /** Domaine de la société du deal (HubSpot), pour repérer un partenaire. */
  dealCompanyDomain: string | null;
  talk: TalkRatio | null;
  /** Noms Coachello par email (table users), pour afficher des noms et pas seulement des emails. */
  internalNamesByEmail?: Map<string, string>;
}

/**
 * Bloc "Faits du meeting" (en français, comme le reste des prompts ; la
 * langue de sortie est imposée à part). Ne lève jamais.
 */
export function renderMeetingFacts(input: MeetingFactsInput): string {
  const lines: string[] = ["## Faits du meeting (calculés en code, ils font foi)"];
  const date = meetingDateLabel(input.meetingStartedAt);
  if (date) {
    lines.push(
      `- Date du meeting : ${date}. Les dates relatives dites dans le call ("vendredi", "la semaine prochaine", "début d'année prochaine", "next quarter") se calculent depuis cette date. N'écris un jour, un mois ou une année que s'ils sont dits ou se déduisent sans ambiguïté ; sinon reprends l'expression telle quelle.`,
    );
  }

  const recorder = (input.recorderEmail ?? "").toLowerCase();
  const internal = input.ctx.internalEmails.map((e) => {
    const name = input.internalNamesByEmail?.get(e);
    return `${name ? `${name} (${e})` : e}${e === recorder ? ", a enregistré" : ""}`;
  });
  if (internal.length) lines.push(`- Coachello présents : ${internal.join(" ; ")}`);

  const dealDomain = (input.dealCompanyDomain ?? "").toLowerCase().replace(/^www\./, "");
  const externals = (input.participants ?? []).filter((p) => p?.email && !/@coachello\./i.test(p.email));
  const isOtherCompany = (email: string | null | undefined) => {
    const d = domainOf(email);
    return !!dealDomain && !!d && !PUBLIC_DOMAINS.has(d) && d !== dealDomain && !d.endsWith(`.${dealDomain}`) && !dealDomain.endsWith(`.${d}`);
  };
  if (externals.length) {
    lines.push(
      `- Externes invités : ${externals
        .map((p) => `${p.name?.trim() ? `${p.name.trim()} ` : ""}(${p.email})${isOtherCompany(p.email) ? " [autre société que celle du deal]" : ""}`)
        .join(" ; ")}`,
    );
  }
  if (dealDomain) {
    lines.push(
      `- Société du deal : ${dealDomain}. Un externe d'une autre société (cabinet, partenaire, revendeur, groupement) n'est NI Coachello NI le client : ne lui attribue jamais une action ou une parole de Coachello, et ne crédite pas le commercial de ce qu'il fait.`,
    );
  }

  const talk = input.talk;
  if (talk && talk.by_speaker.length) {
    const label = (s: TalkRatio["by_speaker"][number]) => {
      if (s.side === "internal") return "Coachello";
      if (s.side === "unknown") return "voix non identifiée";
      const p = participantFor(s.name ?? "", externals);
      return p?.email ? `externe, ${domainOf(p.email)}${isOtherCompany(p.email) ? ", autre société que celle du deal" : ""}` : "externe";
    };
    lines.push(
      `- Ont parlé (noms tels qu'écrits dans la transcription) : ${talk.by_speaker.map((s) => `${s.name} (${label(s)}) ${s.pct} %`).join(" ; ")}. Quelqu'un qui n'est pas dans cette liste n'a rien dit : ne lui prête aucune parole ni aucune question.`,
    );
    const lead = talk.by_speaker.find((s) => s.side === "internal");
    if (lead) {
      lines.push(
        `- Mène le call côté Coachello : ${lead.name} (parle le plus parmi Coachello). Le coaching évalue cette personne ; si un autre Coachello intervient, attribue chaque action à la bonne personne.`,
      );
    }
    lines.push(
      `- Temps de parole mesuré : Coachello ${talk.internal_pct} %, externes ${talk.external_pct} %${talk.unknown_pct ? `, voix non identifiées ${talk.unknown_pct} %` : ""}.`,
    );
    const longs = talk.long_internal_monologues ?? [];
    if (longs.length) {
      lines.push(`- Prises de parole Coachello de 2 minutes ou plus, d'affilée : ${longs.map((m) => `${m.speaker} ${duration(m.seconds)} (à ${mmss(m.start)})`).join(" ; ")}.`);
    } else if (talk.longest_internal_monologue) {
      const m = talk.longest_internal_monologue;
      lines.push(`- Aucune prise de parole Coachello de 2 minutes ou plus. La plus longue : ${m.speaker} ${duration(m.seconds)} (à ${mmss(m.start)}).`);
    }
    lines.push(`- Pour l'écoute active (monologue de plus de 2 minutes, temps de parole), utilise ces mesures : ne les estime jamais toi-même.`);
  }
  return lines.join("\n");
}

/** Encadre le contexte connu AVANT le meeting (HubSpot, meetings précédents) pour qu'il ne ressorte pas comme dit pendant le call. */
export function wrapPriorContext(block: string): string {
  const body = block.trim();
  if (!body) return "";
  return [
    "## CONTEXTE CONNU AVANT CE MEETING (HubSpot, meetings précédents)",
    "Rien dans ce bloc n'a été dit pendant le meeting analysé. Ne reprends aucun de ses faits (chiffre, effectif, nom de programme, date, titre de poste) comme s'il avait été dit dans le call, ni dans une citation. Il sert seulement à comprendre où en est le compte. Un titre de poste ne s'attribue qu'à la personne qui porte exactement ce nom.",
    "",
    body,
    "## FIN DU CONTEXTE CONNU AVANT CE MEETING",
  ].join("\n");
}

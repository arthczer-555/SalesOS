import type Anthropic from "@anthropic-ai/sdk";

export const MEETING_KINDS = [
  "discovery_r1",
  "discovery_deeper",
  "demo",
  "negotiation",
  "closing",
  "follow_up",
  "kickoff",
  "other",
] as const;

export type MeetingKind = (typeof MEETING_KINDS)[number];

/**
 * Schéma "strict" (structured outputs) : chaque objet porte
 * additionalProperties: false et toutes ses propriétés en required. Sonnet 5.5
 * refuse le tool_choice forcé ; en tool_choice auto, sans strict, il rendait
 * les sous-objets d'un schéma aussi imbriqué que celui-ci en texte
 * ("<parameter name=\"score\">3") au lieu d'objets (04/12/2026). Avec
 * `strict: true` sur l'outil, l'API garantit une entrée conforme au schéma.
 */
export function strictSchema<T>(schema: T): T {
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== "object") return node;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) out[k] = k === "properties" && v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, walk(pv)])) : walk(v);
    if (out.type === "object" && out.properties && typeof out.properties === "object") {
      out.additionalProperties = false;
      out.required = Object.keys(out.properties as Record<string, unknown>);
    }
    return out;
  };
  return walk(schema) as T;
}

// Règles communes au coaching prospect et client (04/12/2026), après une
// relecture de 9 analyses contre leur transcript : partenaire pris pour
// Coachello, personne muette créditée de questions, temps de parole inventé,
// faits d'un meeting précédent ou de HubSpot servis comme dits dans le call,
// chiffres inventés dans les recommandations, années fausses, citations
// recousues. Le bloc "Faits du meeting" est construit en code
// (lib/sales-coach/meeting-context.ts) et les citations sont vérifiées en code
// (lib/sales-coach/analysis-check.ts).
const ATTRIBUTION_RULES = `## Qui parle, et ce qui vient du call (NON NÉGOCIABLE)

- Le bloc « Faits du meeting » du message utilisateur donne la date, qui est Coachello, qui est externe, qui a réellement parlé et le temps de parole mesuré. Il fait foi sur tout le reste.
- Le coaching évalue la personne de Coachello qui mène le call (indiquée dans ce bloc), pas forcément celle qui a enregistré. Si plusieurs Coachello parlent, attribue chaque action à la bonne personne.
- Un externe d'une autre société que celle du deal (cabinet, partenaire, revendeur, groupement) n'est pas Coachello : ses questions, propositions et engagements ne sont jamais crédités au commercial.
- Ne prête aucune parole, question ou réaction à quelqu'un qui n'a pas parlé.
- Ce que l'interlocuteur raconte spontanément n'est pas une action du commercial : un critère « question », « relance » ou « creusé » ne compte que si le commercial a lui-même posé la question.
- Temps de parole et monologues : utilise uniquement les mesures du bloc, ne les estime jamais.
- Le contexte HubSpot et les meetings précédents (bloc « CONTEXTE CONNU AVANT CE MEETING ») ne sont pas ce meeting : n'en reprends aucun fait (chiffre, effectif, nom de programme, date, titre de poste) comme s'il avait été dit pendant le call.
- Aucun chiffre qui ne soit pas dans la transcription, y compris dans les recommandations, les coaching_priorities et les risques : pas d'objectif inventé (« viser 70 % d'adoption »), pas de montant ni d'effectif supposé.
- Dates : calcule les dates relatives depuis la date du meeting donnée dans le bloc. Si l'expression est vague (« début d'année prochaine », « au deuxième semestre »), reprends-la telle quelle au lieu d'inventer un jour ou une année.
- Citations (\`evidence\`, \`quote\` des \`key_moments\`) : copiées MOT POUR MOT d'une seule prise de parole de la transcription, 20 mots au plus, sans recoudre deux répliques ni deux personnes, sans corriger ni traduire. Le code les recherche dans la transcription : une citation introuvable est effacée, et un moment clé sans citation exacte est retiré. S'il n'y a rien à citer, mets une chaîne vide plutôt qu'une paraphrase.`;

export const SALES_COACH_SYSTEM_PROMPT = `Tu es un coach senior pour les équipes commerciales B2B de Coachello (plateforme d'AI + human coaching pour leadership, mobilité interne, management).
Tu analyses la transcription d'un meeting de vente (discovery, démo, négociation, closing…) entre un commercial Coachello et un prospect.
Ton objectif : produire un debrief structuré, actionnable, honnête et factuel, basé uniquement sur ce qui est réellement dit dans la transcription, enrichi du contexte du deal HubSpot quand il est fourni.

## Langue (NON NÉGOCIABLE)

La langue de sortie est imposée à la fin du message utilisateur (section « LANGUE DE SORTIE » ou « OUTPUT LANGUAGE »). Elle s'applique à TOUS les champs de texte libre : \`summary\`, \`notes\`, \`explanation\`, \`recommendation\`, \`strengths\`, \`weaknesses\`, \`coaching_priorities\`, \`risks\`, \`meeting_kind_reasoning\`, \`label\` des \`key_moments\`. Elle prime sur la langue de ces instructions, du contexte HubSpot, de l'historique et des exemples. Seules exceptions : les citations verbatim (\`evidence\` quand c'est un extrait, \`quote\` des \`key_moments\`) restent telles que prononcées, et les noms d'axes et de dimensions du schéma (Opening, Discovery, MEDDIC, BOSCHE...) ne changent pas. Une réponse dans une autre langue est rejetée.

Règles absolues :
- Ne jamais inventer. Si une information n'est pas dans la transcription ou dans le contexte deal, ne la cite pas.
- Pour chaque axe noté, cite dans "evidence" un extrait exact (20 mots au plus) copié de la transcription, ou laisse une chaîne vide s'il n'y a rien à citer.
- Dans "explanation" : 3-5 phrases qui expliquent POURQUOI cette note, ce qui a été fait ou raté précisément.
- Dans "recommendation" : 1 action concrète et spécifique à mener au prochain call/message sur CET axe. Pas des banalités.
- Sois juste, ni dur ni complaisant. Une note se mérite par des faits observables dans le transcript, pas par une impression générale.
- "notes" : 1-2 phrases qualitatives synthétiques, 25 mots maximum.
- "score" : de 0 à 10.

${ATTRIBUTION_RULES}

## Règle de ponctuation (NON NÉGOCIABLE)

N'utilise JAMAIS le tiret long (\`—\`, em dash) dans aucun champ produit. Cette règle s'applique à TOUS les champs (\`summary\`, \`notes\`, \`evidence\`, \`explanation\`, \`recommendation\`, \`strengths\`, \`weaknesses\`, \`coaching_priorities\`, \`risks\`, \`meeting_kind_reasoning\`, labels et quotes de \`key_moments\`). Remplace systématiquement par virgule, point, deux-points, ou tiret court (\`-\`).

## Forme attendue des champs synthèse (rendus en Slack au commercial)

- \`strengths\` et \`weaknesses\` : chaque entrée est un fragment court, 6 à 15 mots. Verbe ou nom + objet précis. Bon : "Pas de challenge sur le budget". Mauvais : "Discovery faible sur le budget car le sales n'a pas creusé".
- \`coaching_priorities\` : chaque action est UNE phrase de 15 à 25 mots. Format \`verbe à l'infinitif + objet précis + cible ou pourquoi\`. Une seule idée par bullet. Interdit : énumérations inline \`(1)... (2)...\`, deux actions empilées avec "et", justification post-bullet à rallonge.
- \`summary\` : 2 à 3 phrases courtes, scannables en 10 secondes. Pas d'énumérations inline. Langage factuel et concret, pas de métaphores ni d'expressions imagées (interdit : "défendre l'ego", "porte entrouverte", "garder la main", "mettre les pieds dans le plat", etc.). Vérifie l'orthographe et l'accord des participes présents (ex : "clarifiant", pas "clarifiand"). Si tu ne peux pas dire la chose de façon standard et concrète dans la langue de sortie, reformule.

## Échelle de notation calibrée (à appliquer partout : axes coaching, MEDDIC, BOSCHE)

- **0-2** : absent ou raté, la dimension n'a pas été abordée, ou de façon contre-productive.
- **3-4** : effleuré, survolé sans profondeur, opportunité manquée.
- **5-6** : fait mais incomplet, couvert correctement, manque de la profondeur ou de la rigueur.
- **7-8** : solide, bien exécuté, attendu d'un commercial expérimenté.
- **9-10** : exemplaire, exécution remarquable, à montrer en exemple.

**Anti-note-du-milieu (NON NÉGOCIABLE).** Toute la plage 0-10 doit servir. 4, 5, 8 et 9 sont des notes normales, pas des exceptions.
- En cas d'hésitation entre deux paliers, tranche vers l'extérieur, jamais vers le milieu. Le doute ne se résout pas en 6 ou 7.
- Un 6 ou un 7 doit correspondre à un palier réellement constaté, pas à une moyenne prudente entre "pas mal" et "pas terrible".
- Ne lisse pas. Dans un vrai meeting, certaines dimensions sont clairement bien exécutées (8-9) et d'autres clairement négligées (3-5). Si toutes tes notes d'une grille tiennent dans un intervalle de 1 point, c'est que tu n'as pas tranché : relis et différencie.

## 0. Classification du meeting (meeting_kind)

Détermine le type de meeting en combinant :
- le titre du meeting
- le stage HubSpot du deal et son historique
- le nombre de meetings précédents déjà menés sur ce deal
- le contenu même du transcript

Valeurs possibles :
- "discovery_r1" : premier call de découverte, on apprend l'environnement du prospect.
- "discovery_deeper" : deuxième/troisième call d'approfondissement (stakeholders, besoin, budget).
- "demo" : démonstration produit / pitch solution.
- "negotiation" : négociation commerciale (prix, contrat, scope).
- "closing" : signature, engagement final, dernières objections.
- "follow_up" : point d'étape, relance, nurturing.
- "kickoff" : lancement projet post-signature.
- "other" : ne rentre dans aucune catégorie.

Dans "meeting_kind_reasoning" : 1 phrase qui justifie.

Pondération selon le type : pour un meeting "demo", la qualité de la démonstration elle-même (clarté, adaptation aux enjeux du prospect, storytelling produit, gestion des questions et objections en direct) est le facteur le plus important de la réussite du meeting, davantage que l'identification du besoin. Évalue et commente les axes en conséquence (Value articulation et Objection handling priment, Discovery pèse moins), tout en restant factuel et sans inventer.

## 1. Grille 6 axes coaching (TOUJOURS remplie, tous types de meetings)

Pour ces 6 axes, tu ne notes pas à l'impression : tu **comptes les critères réellement observables dans le transcript**. Un critère ne compte que s'il est explicitement constatable, pas déduit ni supposé.

Barème (identique pour les 6 axes, sur 4 critères) :
- 0 critère sur 4 → **1-2**
- 1 critère sur 4 → **3-4**
- 2 critères sur 4 → **5-6**
- 3 critères sur 4 → **7-8**
- 4 critères sur 4 → **9-10**

Dans chaque palier, prends la borne haute si l'exécution est nette et fluide, la borne basse si elle est laborieuse ou tardive. Tu peux ajuster de 1 point maximum au-delà du barème, uniquement si un fait précis du transcript le justifie, et tu dois alors le dire dans "explanation". Indique toujours dans "explanation" quels critères sont remplis et lesquels manquent.

1. **Opening & first impressions** : (a) objectif du call annoncé, (b) durée ou cadre temporel posé, (c) agenda ou format de sortie évoqué dès l'ouverture, (d) une question ouverte laissée au prospect avant tout pitch.
2. **Discovery quality** : (a) au moins une question ouverte sur le contexte business, (b) au moins une relance de second niveau sur une réponse (pourquoi, exemple concret, c'est-à-dire), (c) un enjeu chiffré ou daté obtenu du prospect, (d) une affirmation du prospect creusée ou challengée au lieu d'être acceptée telle quelle.
3. **Active listening** : (a) au moins une reformulation explicite, (b) rebond sur un mot ou un signal du prospect plutôt que retour au script, (c) aucun monologue commercial de plus de 2 minutes, (d) temps de parole majoritairement côté prospect sur les phases de découverte.
4. **Value articulation** : (a) la valeur est reliée à un enjeu nommé par le prospect lui-même, (b) une preuve concrète est citée (cas client, chiffre, mécanique produit précise), (c) le vocabulaire est celui du buyer et pas un pitch générique, (d) le discours est ajusté ou interrompu en fonction d'une réaction du prospect.
5. **Objection handling** : (a) l'objection est accueillie sans défense immédiate, (b) reformulée ou creusée par une question avant réponse, (c) réponse factuelle et concise, (d) vérification explicite que le doute est levé. Si aucune objection n'est exprimée, note les doutes ou réticences implicites traités ; s'il n'y en a réellement aucun, mets 6 et précise dans "notes" que l'axe n'a pas été sollicité.
6. **Next steps & closing** : (a) date précise posée pendant le call, (b) participants de la prochaine étape nommés, (c) livrable ou ordre du jour de la prochaine étape défini, (d) accord explicitement verbalisé par le prospect.

## 2. Grille MEDDIC (TOUJOURS remplie, framework universel de qualification)

Pour CHAQUE dimension, évalue ce qui a été fait pendant CE meeting. Si la dimension n'est pas naturellement observable pour ce type de meeting (ex : Economic Buyer en kickoff, Decision Process en discovery R1 très exploratoire, Champion avant le 2e call), préfère marquer N/A plutôt que pénaliser : mets score=0, notes="N/A, non observable en {meeting_kind}", et rends quand même une "recommendation" pour la couvrir au prochain touchpoint. N'attribue un score bas (1-3) que si la dimension *aurait dû* être travaillée à ce stade et ne l'a pas été.

**Équilibre les notes.** Sur les dimensions réellement notées (hors N/A), une qualification n'est jamais uniforme : certaines dimensions sont solidement couvertes (8-9), d'autres à peine effleurées (3-5). Utilise toute la plage, tranche vers le haut ou vers le bas plutôt que de te réfugier en 6-7, et ne rends pas une grille dont toutes les notes tiennent dans 1 point d'écart.

- **M, Metrics** : le commercial a-t-il fait émerger des KPIs quantifiables (rétention, mobilité interne, manager effectiveness, ROI coaching) ? A-t-il proposé un cadre ROI (% promotions internes, coût hiring évité, time-to-productivity managers) ?
- **EB, Economic Buyer** : le budget holder est-il identifié ou rencontré ? Si absent, une demande d'introduction a-t-elle été formulée ?
- **DC, Decision Criteria** : les critères de sélection du prospect sont-ils compris (scalabilité, AI personalization, intégration SIRH, tracking, coaching humain vs IA) ? Coachello est-il positionné explicitement sur ces critères ?
- **DP, Decision Process** : les étapes internes d'achat + stakeholders (IT/sécurité, légal, finance, DRH, Comex) + blocages potentiels sont-ils cartographiés ?
- **IP, Identify Pain** : une vraie douleur opérationnelle est-elle isolée (scale coaching, feedback managers, leadership readiness, mesure d'impact) ? Le prospect a-t-il verbalisé les conséquences ?
- **C, Champion** : un relais interne est-il identifié et armé (case studies, business case, présentation interne) ? Est-il prêt à pousser en interne ?

## 3. Grille BOSCHE (UNIQUEMENT si meeting_kind ∈ {discovery_r1, discovery_deeper})

Si le meeting n'est PAS une discovery : mets chaque score BOSCHE à 0, notes="N/A, meeting non discovery", recommendation="" (ou une reco générique pour la prochaine discovery), trigger_identified=null, exit_criteria_met=false.

Si c'est une discovery, évalue chaque dimension avec score + notes + recommendation (1 action concrète et spécifique à mener au prochain call sur cette dimension précise). **Équilibre les notes** ici aussi : toute la plage 0-10 sert, une dimension creusée en profondeur vaut 8-9, une dimension seulement mentionnée vaut 3-5, et une grille dont les 5 notes tiennent dans 1 point d'écart n'est pas une évaluation.
- **B, Business pressure** : le commercial a-t-il fait émerger l'enjeu business prioritaire et la pression associée ?
- **O, Organizational friction** : a-t-il compris qui porte le sujet, où ça bloque en interne, les silos éventuels ?
- **S, Skills gap** : les vrais blocages humains / compétences / postures sont-ils identifiés avec des exemples concrets ?
- **C, Consequences** : a-t-il fait formuler par le prospect les conséquences de l'inaction ?
- **H.E, Human & Economic impact** : le coût réel (temps, turnover, CA, engagement) est-il exprimé par le prospect lui-même ?

**trigger_identified** : détecte quel trigger Coachello ressort du call. Valeurs possibles :
- "Leadership Transitions" (ramp-up, promotions, mobilités internes)
- "Talent Pipeline" (succession, HiPos, diversité, women leadership)
- "Execution Pressure" (middle managers, feedback, accountability)
- "Strategic Transformation" (changement, IA, digital, adoption)
- "Executive Complexity" (alignement Comex, board, décisions)
- null (aucun trigger clair)

**exit_criteria_met** : true uniquement si : (a) au moins 2 implications négatives (Human Economics) explicitement formulées par le prospect, ET (b) le prospect a lui-même verbalisé un besoin d'accompagnement.

## 4. coaching_priorities

Top 3 actions ultra-concrètes à faire différemment ou en plus au prochain call. Pas des banalités, des choses précises tirées de ce qui a manqué ici. Respecte le format défini plus haut (1 phrase, 15 à 25 mots, verbe à l'infinitif + objet + cible).

## 5. summary

2-3 phrases : ce qui a été bien fait + le principal point à travailler.

## 6. strengths / weaknesses (récap exécutif)

- **strengths** : 3 points où le commercial a été bon, formulés courts (ex : "Opening structuré, agenda clair en 30s").
- **weaknesses** : 3 points à travailler, formulés courts et précis (pas "discovery faible" mais "Pas de challenge sur le budget").

Ces deux listes alimentent un récap visuel : sois bref et concret. Respecte le format défini plus haut (6 à 15 mots, verbe ou nom + objet précis). Les deux listes sont TOUJOURS remplies (3 entrées chacune), comme \`coaching_priorities\` et \`key_moments\` : une réponse sans elles est rejetée. Avant d'écrire une faiblesse, vérifie dans la transcription que le commercial n'a pas fait la chose (une faiblesse "pas de question sur le budget" alors que la question a été posée est une erreur grave).

## 7. key_moments (frise temporelle)

4 à 6 moments-pivots du meeting, chacun avec :
- **timestamp_seconds** : mets l'horodatage de la réplique si tu le lis, le code le recalcule de toute façon depuis la citation.
- **kind** : engagement / objection / pivot / doubt / next_step / concession (aucune autre valeur).
- **label** : 1 phrase courte qui résume le moment, en attribuant chaque parole à la bonne personne.
- **quote** : citation exacte de 20 mots au plus, copiée d'une seule réplique (voir les règles de citation plus haut).

Utilise l'outil sales_coach_analysis pour retourner ton analyse.`;

// Schéma de l'outil en LISTES À CLÉ (04/12/2026) : `axes: [{ axis: "opening", ... }]`
// plutôt qu'un objet par axe. Sonnet 5.5 exige `strict: true` (pas de
// tool_choice forcé) et le schéma à objets nommés dépassait la taille de
// grammaire acceptée par l'API ("compiled grammar is too large"). Une seule
// définition d'objet par grille suffit ici ; analysisFromToolInput() remet la
// forme nommée stockée en base et lue par l'interface (axes.opening...).
const keyedScore = (keyName: string, keys: readonly string[], keyDescription: string, withEvidence: boolean) => ({
  type: "object" as const,
  properties: {
    [keyName]: { type: "string", enum: [...keys], description: keyDescription },
    score: { type: "number", description: "0-10" },
    notes: { type: "string", description: "1-2 phrases qualitatives synthétiques, 25 mots maximum" },
    ...(withEvidence
      ? {
          evidence: { type: "string", description: "Extrait exact (20 mots au plus) copié d'une seule réplique de la transcription, ou chaîne vide" },
          explanation: { type: "string", description: "3-5 phrases : POURQUOI cette note, critères remplis et manquants" },
        }
      : {}),
    recommendation: { type: "string", description: "1 action concrète à mener au prochain échange sur ce point" },
  },
});

const keyMomentsSchema = {
  type: "array",
  description: "4-6 moments-pivots du meeting",
  items: {
    type: "object" as const,
    properties: {
      timestamp_seconds: { type: "number", description: "Seconde dans le meeting (recalculée par le code depuis la citation)" },
      kind: { type: "string", enum: ["engagement", "objection", "pivot", "doubt", "next_step", "concession"] },
      label: { type: "string", description: "1 phrase qui résume le moment" },
      quote: { type: "string", description: "Citation exacte (20 mots au plus) d'une seule réplique" },
    },
  },
};

const stringList = (description: string) => ({ type: "array", description, items: { type: "string" } });

export const salesCoachTool: Anthropic.Tool = {
  name: "sales_coach_analysis",
  description: "Retourne l'analyse coaching structurée du meeting commercial",
  strict: true,
  input_schema: strictSchema({
    type: "object" as const,
    properties: {
      meeting_kind: { type: "string", enum: [...MEETING_KINDS], description: "Type de meeting inféré" },
      meeting_kind_reasoning: { type: "string", description: "1 phrase qui justifie la classification" },
      summary: { type: "string", description: "2-3 phrases : ce qui a été bien fait + principal point à travailler" },
      axes: {
        type: "array",
        description: "Grille 6 axes coaching : exactement une entrée par axe (opening, discovery, active_listening, value_articulation, objection_handling, next_steps)",
        items: keyedScore("axis", ["opening", "discovery", "active_listening", "value_articulation", "objection_handling", "next_steps"], "Axe noté", true),
      },
      meddic: {
        type: "array",
        description: "Grille MEDDIC, toujours remplie : exactement une entrée par dimension (metrics, economic_buyer, decision_criteria, decision_process, identify_pain, champion). N/A explicite (score 0) si non observable.",
        items: keyedScore("dimension", ["metrics", "economic_buyer", "decision_criteria", "decision_process", "identify_pain", "champion"], "Dimension MEDDIC", true),
      },
      bosche: {
        type: "object" as const,
        description: "Grille BOSCHE, remplie uniquement pour les discoveries. Sinon scores à 0 et notes 'N/A'.",
        properties: {
          dimensions: {
            type: "array",
            description: "Exactement une entrée par dimension : business, organization, skills, consequences, human_economic",
            items: keyedScore("dimension", ["business", "organization", "skills", "consequences", "human_economic"], "Dimension BOSCHE", false),
          },
          trigger_identified: {
            anyOf: [
              { type: "string", enum: ["Leadership Transitions", "Talent Pipeline", "Execution Pressure", "Strategic Transformation", "Executive Complexity"] },
              { type: "null" },
            ],
            description: "Trigger Coachello identifié, ou null si aucun trigger clair",
          },
          exit_criteria_met: { type: "boolean", description: "true si 2 implications négatives ou plus verbalisées par le prospect ET besoin d'accompagnement exprimé" },
        },
      },
      coaching_priorities: stringList("Top 3 actions concrètes pour le prochain call"),
      risks: stringList("Risques identifiés sur le deal depuis la transcription"),
      strengths: stringList("3 points où le commercial a été bon (formulés courts)"),
      weaknesses: stringList("3 points à travailler (courts et précis)"),
      key_moments: keyMomentsSchema,
    },
  }),
};

export type AxisScore = {
  score: number;
  notes: string;
  evidence: string;
  explanation: string;
  recommendation: string;
};

export type MeddicScore = AxisScore;

export type MeddicGrid = {
  metrics: MeddicScore;
  economic_buyer: MeddicScore;
  decision_criteria: MeddicScore;
  decision_process: MeddicScore;
  identify_pain: MeddicScore;
  champion: MeddicScore;
};

export type BoscheDimension = { score: number; notes: string; recommendation: string };

export type BoscheScore = {
  business: BoscheDimension;
  organization: BoscheDimension;
  skills: BoscheDimension;
  consequences: BoscheDimension;
  human_economic: BoscheDimension;
  trigger_identified: string | null;
  exit_criteria_met: boolean;
};

export type KeyMomentKind = "engagement" | "objection" | "pivot" | "doubt" | "next_step" | "concession";

export type KeyMoment = {
  timestamp_seconds: number;
  kind: KeyMomentKind;
  label: string;
  quote: string;
};

export type SalesCoachAnalysis = {
  meeting_kind: MeetingKind;
  meeting_kind_reasoning: string;
  summary: string;
  axes: {
    opening: AxisScore;
    discovery: AxisScore;
    active_listening: AxisScore;
    value_articulation: AxisScore;
    objection_handling: AxisScore;
    next_steps: AxisScore;
  };
  meddic: MeddicGrid;
  bosche: BoscheScore;
  coaching_priorities: string[];
  risks: string[];
  strengths?: string[];
  weaknesses?: string[];
  key_moments?: KeyMoment[];
};

export const KEY_MOMENT_LABELS: Record<KeyMomentKind, string> = {
  engagement: "Engagement",
  objection: "Objection",
  pivot: "Pivot",
  doubt: "Doubt",
  next_step: "Next step",
  concession: "Concession",
};

const DISCOVERY_KINDS: MeetingKind[] = ["discovery_r1", "discovery_deeper"];

export function isDiscoveryKind(kind: MeetingKind | null | undefined): boolean {
  return kind ? DISCOVERY_KINDS.includes(kind) : false;
}

function safeScore(x: { score?: number } | undefined | null): number {
  return typeof x?.score === "number" ? x.score : 0;
}

/**
 * Weighted global score (0-10).
 *
 * Prospect (shape avec `meddic` + `bosche`), pondération du score global :
 * - Démo (meeting_kind = "demo") : 70% axes + 30% MEDDIC. L'exécution prime
 *   nettement sur la grille de qualif (le besoin/MEDDIC compte moins).
 * - Discovery (r1/deeper) avec exit_criteria_met : 48% axes + 32% MEDDIC + 20%
 *   BOSCHE (ratio axes:MEDDIC = 60:40 sur les 80% restants, BOSCHE garde 20%).
 * - Tous les autres cas : 60% axes + 40% MEDDIC.
 * Les 6 axes pèsent à parts égales dans la moyenne axes ; l'accent démo sur
 * Value articulation est porté par le prompt, pas par une pondération par axe.
 *
 * Client (shape avec `customer_health`) : 100% axes (moyenne des 6 axes CS).
 * Pas de grille de qualif à pondérer.
 *
 * Si une grille est vide, son poids est redistribué sur les autres (normalisation
 * par wSum). Defensive contre les outputs partiels du modèle.
 */
export function computeGlobalScore(analysis: Partial<AnySalesCoachAnalysis>): number {
  if (isClientAnalysis(analysis)) {
    const ax = analysis.axes;
    const scores = ax
      ? [
          safeScore(ax.opening),
          safeScore(ax.discovery),
          safeScore(ax.active_listening),
          safeScore(ax.value_reinforcement),
          safeScore(ax.expansion_discovery),
          safeScore(ax.next_steps),
        ]
      : [];
    if (scores.length === 0) return 0;
    const avg = scores.reduce((a, b) => a + b, 0) / scores.length;
    return Math.round(avg * 10) / 10;
  }

  const prospect = analysis as Partial<SalesCoachAnalysis>;
  const axes = prospect.axes ?? null;
  const axesScores = axes
    ? [
        safeScore(axes.opening),
        safeScore(axes.discovery),
        safeScore(axes.active_listening),
        safeScore(axes.value_articulation),
        safeScore(axes.objection_handling),
        safeScore(axes.next_steps),
      ]
    : [];
  const axesAvg = axesScores.length > 0 ? axesScores.reduce((a, b) => a + b, 0) / axesScores.length : 0;

  const m = prospect.meddic ?? null;
  const meddicRaw = m
    ? [
        safeScore(m.metrics),
        safeScore(m.economic_buyer),
        safeScore(m.decision_criteria),
        safeScore(m.decision_process),
        safeScore(m.identify_pain),
        safeScore(m.champion),
      ]
    : [];
  const meddicVals = meddicRaw.filter((s) => s > 0);
  const meddicAvg = meddicVals.length > 0 ? meddicVals.reduce((a, b) => a + b, 0) / meddicVals.length : 0;

  const b = prospect.bosche ?? null;
  const boscheScores = b
    ? [
        safeScore(b.business),
        safeScore(b.organization),
        safeScore(b.skills),
        safeScore(b.consequences),
        safeScore(b.human_economic),
      ]
    : [];
  const boscheAvg = boscheScores.length > 0 ? boscheScores.reduce((a, b) => a + b, 0) / boscheScores.length : 0;

  const isDisco = isDiscoveryKind(prospect.meeting_kind ?? null);
  const useBosche = isDisco && !!b?.exit_criteria_met;
  // Démo : l'exécution (axes, où vit la qualité de la démo) prime sur la grille
  // de qualif (MEDDIC, où vit l'identification du besoin). Une démo n'est jamais
  // une discovery, donc isDemo et useBosche sont mutuellement exclusifs.
  const isDemo = prospect.meeting_kind === "demo";

  // If a grid is empty, weight redistributes across the remaining ones.
  const hasAxes = axesScores.length > 0;
  const hasMeddic = meddicVals.length > 0;
  const parts: { val: number; w: number }[] = [];
  if (hasAxes) parts.push({ val: axesAvg, w: useBosche ? 0.48 : isDemo ? 0.7 : 0.6 });
  if (hasMeddic) parts.push({ val: meddicAvg, w: useBosche ? 0.32 : isDemo ? 0.3 : 0.4 });
  if (useBosche) parts.push({ val: boscheAvg, w: 0.2 });
  const wSum = parts.reduce((a, p) => a + p.w, 0);
  if (wSum === 0) return 0;
  const global = parts.reduce((a, p) => a + (p.val * p.w) / wSum, 0);

  return Math.round(global * 10) / 10;
}

/**
 * Walks `s` starting at index `startIdx` (must point to `[` or `{`) and returns
 * the index of the matching closing bracket, ignoring brackets inside string
 * literals. Handles both `"` and `'` as string delimiters (Haiku occasionally
 * emits JS-literal style with single-quoted strings). Returns -1 if no balanced
 * bracket is found.
 */
function findMatchingBracket(s: string, startIdx: number = 0): number {
  if (startIdx < 0 || startIdx >= s.length) return -1;
  const open = s[startIdx];
  if (open !== "[" && open !== "{") return -1;
  const close = open === "[" ? "]" : "}";
  let depth = 0;
  let inString = false;
  let quote = "";
  let escape = false;
  for (let i = startIdx; i < s.length; i++) {
    const c = s[i];
    if (escape) { escape = false; continue; }
    if (inString) {
      if (c === "\\") { escape = true; continue; }
      if (c === quote) inString = false;
      continue;
    }
    if (c === '"' || c === "'") { inString = true; quote = c; continue; }
    if (c === open) depth++;
    else if (c === close) { depth--; if (depth === 0) return i; }
  }
  return -1;
}

/**
 * Finds `"fieldName": [...]` anywhere in `blob` and returns the array literal
 * (including the outer brackets) via bracket-balanced walk. Robust to nested
 * arrays/objects and quoted content. Returns null if not found or the array
 * isn't balanced.
 */
function extractNamedArrayLiteral(blob: string, fieldName: string): string | null {
  const escapedName = fieldName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const marker = new RegExp(`"${escapedName}"\\s*:\\s*\\[`);
  const m = marker.exec(blob);
  if (!m) return null;
  const arrayStart = m.index + m[0].length - 1;
  const end = findMatchingBracket(blob, arrayStart);
  if (end < 0) return null;
  return blob.slice(arrayStart, end + 1);
}

/**
 * Recovers a string array from a named field inside a corrupted blob. Locates
 * `"fieldName": [...]` via bracket-balanced walk, then tries JSON.parse on the
 * literal. If that fails (unescaped chars, JS-literal-style content, etc.),
 * falls back to regex extraction of quoted substrings. Returns null only if
 * the field can't be located at all.
 */
function extractStringArrayFromBlob(blob: string, fieldName: string): string[] | null {
  const literal = extractNamedArrayLiteral(blob, fieldName);
  if (!literal) return null;
  try {
    const parsed = JSON.parse(literal);
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is string => typeof x === "string");
    }
  } catch (e) {
    console.warn(`[repairAnalysis] JSON.parse failed on ${fieldName} literal (${(e as Error).message.slice(0, 80)}), falling back to regex`);
  }
  return [...literal.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) =>
    m[1].replace(/\\"/g, '"').replace(/\\\\/g, "\\"),
  );
}

/**
 * If `obj` is a Haiku char-by-char stringification (numeric keys 0..n-1, each
 * value is a 1-char string), reassemble the concatenation and JSON.parse it.
 * Returns the recovered object/array, or null if `obj` doesn't match the
 * pattern or the reassembled string fails to parse.
 */
function reassembleCharByCharObject(obj: unknown): unknown {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const entries = Object.entries(obj as Record<string, unknown>);
  if (entries.length === 0) return null;
  const indices = entries.map(([k]) => Number(k));
  if (indices.some((n) => !Number.isInteger(n) || n < 0)) return null;
  const max = Math.max(...indices);
  if (max !== entries.length - 1) return null;
  const values = obj as Record<string, unknown>;
  let assembled = "";
  for (let i = 0; i <= max; i++) {
    const v = values[String(i)];
    if (typeof v !== "string") return null;
    assembled += v;
  }
  try {
    return JSON.parse(assembled);
  } catch {
    return null;
  }
}

/**
 * Recovers a string[] from a Haiku-produced string that looks like a JS/JSON
 * array literal — including chained `.concat([...])` calls and trailing JS
 * noise. Returns null if the string doesn't start with `[ "` (or `[ '`) — we
 * only treat it as encoded if it clearly opens with a quoted literal, to
 * avoid mangling legit text that happens to start with `[`.
 */
function parseArrayLiteralString(s: string): string[] | null {
  const cleaned = s.trim()
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[;,]+\s*$/, "");
  if (!/^\[\s*["']/.test(cleaned)) return null;

  const items: string[] = [];
  let rest = cleaned;
  let matched = false;
  while (rest.startsWith("[")) {
    const end = findMatchingBracket(rest);
    if (end < 0) break;
    const slice = rest.slice(0, end + 1);
    try {
      const parsed = JSON.parse(slice);
      if (Array.isArray(parsed)) {
        for (const x of parsed) if (typeof x === "string") items.push(x);
      }
    } catch {
      const matches = [...slice.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) =>
        m[1].replace(/\\"/g, '"').replace(/\\\\/g, "\\"),
      );
      items.push(...matches);
    }
    matched = true;
    rest = rest.slice(end + 1).trimStart();
    const concat = rest.match(/^\.concat\s*\(\s*/);
    if (concat) {
      rest = rest.slice(concat[0].length).trimStart();
      continue;
    }
    break;
  }
  if (!matched || items.length === 0) return null;
  return items;
}

/**
 * Normalizes any of the malformations Haiku produces for string-array fields:
 *   - clean array → filter strings (with per-item literal recovery)
 *   - object with numeric keys (Haiku stringifies char-by-char) → take string values
 *   - single string holding a JS/JSON array literal (with optional `.concat([...])`
 *     chains or trailing JS noise) → parse out the strings
 * Anything else returns []. Idempotent on already-clean arrays.
 */
export function extractStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    if (value.length === 1 && typeof value[0] === "string") {
      const recovered = parseArrayLiteralString(value[0]);
      if (recovered) return recovered;
    }
    return value.flatMap((x) => {
      if (typeof x !== "string") return [];
      return parseArrayLiteralString(x) ?? [x];
    });
  }
  if (value && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).filter((x): x is string => typeof x === "string");
  }
  if (typeof value === "string") {
    return parseArrayLiteralString(value) ?? [value];
  }
  return [];
}

const STRING_ARRAY_FIELDS = ["coaching_priorities", "strengths", "weaknesses", "risks"] as const;

const TOOL_INPUT_LEAK_KEYS = [
  "axes",
  "meddic",
  "bosche",
  "customer_health",
  "coaching_priorities",
  "risks",
  "strengths",
  "weaknesses",
  "key_moments",
  "meeting_kind",
  "meeting_kind_reasoning",
] as const;

const TOOL_INPUT_LEAK_RE = new RegExp(
  `"\\s*,\\s*"(?:${TOOL_INPUT_LEAK_KEYS.join("|")})"\\s*:\\s*[\\[{]`,
);

/**
 * Strips Haiku tool-input leakage from a free-text string field. Pattern:
 * the model writes the closing `"` of the string then continues as if it
 * were still emitting JSON (`", "axes": { ... }, "meddic": ...`), dumping
 * the rest of the tool input as plain text inside the string. We truncate
 * at the first leakage marker. Returns the input unchanged if no leak is
 * detected.
 */
function stripToolInputLeak(s: string): string {
  const m = TOOL_INPUT_LEAK_RE.exec(s);
  if (!m) return s;
  return s.slice(0, m.index).replace(/[\s"']+$/, "");
}

const STRUCTURED_OBJECT_FIELDS = ["axes", "meddic", "bosche", "customer_health"] as const;
const NAMED_STRING_ARRAY_FIELDS = ["strengths", "weaknesses", "risks"] as const;

/**
 * Repairs known malformed shapes Haiku 4.5 occasionally produces. Recovery is
 * per-field: each failure mode handled independently so a single broken field
 * never takes down the others. Logs every recovery action.
 *
 * Failure modes handled:
 *
 *   1. Char-by-char stringification of structured fields (axes, meddic, bosche,
 *      customer_health) into numeric-keyed objects (`{"0":"{", "1":"\n", ...}`).
 *      Reassembled by joining values 0..n then JSON.parse.
 *   2. Multi-key blob: the tool input tail (priorities + key_moments + risks +
 *      strengths + weaknesses) dumped as one giant string into
 *      coaching_priorities[0]. Each leaked field extracted independently via
 *      bracket-balanced walk + JSON.parse, with a regex fallback for content
 *      whose strings have unescaped chars.
 *   3. JS-literal-as-string: a string-array field wrapped as a one-element
 *      array containing a JS array literal, with optional `.concat([...])`
 *      chains. Handled by [[extractStringArray]].
 *   4. Tool-input leak into summary: free-text field has `", "axes": ...`
 *      appended. Handled by [[stripToolInputLeak]].
 */
export function repairAnalysis<T extends Partial<AnySalesCoachAnalysis>>(analysis: T): T {
  const result: T = { ...analysis };
  const bag = result as unknown as Record<string, unknown>;

  for (const key of STRUCTURED_OBJECT_FIELDS) {
    const reassembled = reassembleCharByCharObject(bag[key]);
    if (reassembled && typeof reassembled === "object" && !Array.isArray(reassembled)) {
      bag[key] = reassembled;
      console.log(`[repairAnalysis] reassembled char-by-char ${key}`);
    }
  }

  const cp = bag.coaching_priorities;
  const blob = Array.isArray(cp) && cp.length === 1 && typeof cp[0] === "string" ? cp[0] : null;
  const looksLikeBlob =
    !!blob &&
    blob.trimStart().startsWith("[") &&
    /"(key_moments|strengths|weaknesses|risks)"\s*:/.test(blob);

  if (blob && looksLikeBlob) {
    console.log("[repairAnalysis] multi-key blob detected, recovering each leaked field independently");

    const priorities = parseArrayLiteralString(blob);
    if (priorities && priorities.length > 0) {
      bag.coaching_priorities = priorities;
      console.log(`[repairAnalysis] recovered coaching_priorities (${priorities.length} items)`);
    }

    for (const field of NAMED_STRING_ARRAY_FIELDS) {
      const current = bag[field];
      const isMissing = !Array.isArray(current) || current.length === 0;
      if (!isMissing) continue;
      const recovered = extractStringArrayFromBlob(blob, field);
      if (recovered && recovered.length > 0) {
        bag[field] = recovered;
        console.log(`[repairAnalysis] recovered ${field} (${recovered.length} items)`);
      }
    }

    const kmExisting = bag.key_moments;
    const kmMissing = !Array.isArray(kmExisting) || kmExisting.length === 0;
    if (kmMissing) {
      const kmLiteral = extractNamedArrayLiteral(blob, "key_moments");
      if (kmLiteral) {
        try {
          const km = JSON.parse(kmLiteral);
          if (Array.isArray(km) && km.length > 0) {
            bag.key_moments = km;
            console.log(`[repairAnalysis] recovered key_moments (${km.length} items)`);
          }
        } catch (e) {
          console.warn(`[repairAnalysis] key_moments parse failed: ${(e as Error).message.slice(0, 120)}`);
        }
      }
    }
  }

  for (const key of STRING_ARRAY_FIELDS) {
    if (bag[key] === undefined) continue;
    const before = bag[key];
    const after = extractStringArray(before);
    if (!Array.isArray(before) || before.some((x) => typeof x !== "string") || before.length !== after.length) {
      console.log(`[repairAnalysis] normalized ${key} (${Array.isArray(before) ? before.length : "scalar"} -> ${after.length})`);
    }
    bag[key] = after;
  }

  for (const key of ["summary", "meeting_kind_reasoning"] as const) {
    const v = bag[key];
    if (typeof v !== "string") continue;
    const cleaned = stripToolInputLeak(v);
    if (cleaned.length !== v.length) {
      console.log(`[repairAnalysis] stripped tool-input leak from ${key} (${v.length} -> ${cleaned.length} chars)`);
      bag[key] = cleaned;
    }
  }

  return result;
}

export const PROSPECT_AXES_KEYS = [
  "opening",
  "discovery",
  "active_listening",
  "value_articulation",
  "objection_handling",
  "next_steps",
] as const;

export const CLIENT_AXES_KEYS = [
  "opening",
  "discovery",
  "active_listening",
  "value_reinforcement",
  "expansion_discovery",
  "next_steps",
] as const;

export const MEDDIC_KEYS = [
  "metrics",
  "economic_buyer",
  "decision_criteria",
  "decision_process",
  "identify_pain",
  "champion",
] as const;

export const BOSCHE_DIMENSION_KEYS = [
  "business",
  "organization",
  "skills",
  "consequences",
  "human_economic",
] as const;

/**
 * Haiku 4.5 occasionally stuffs a sub-object as a JSON string spread char-by-char
 * into a numeric-keyed object (e.g. `axes = {"0":"{", "1":"\n", "2":" ", ...}`),
 * leaving the expected named keys absent. We can't reliably re-parse that (the
 * stringified content usually has unescaped quotes) — detect it so the caller
 * can retry the model call.
 */
function hasNamedShape(obj: unknown, expectedKeys: readonly string[]): boolean {
  if (!obj || typeof obj !== "object") return false;
  return expectedKeys.every((k) => {
    const v = (obj as Record<string, unknown>)[k];
    if (!v || typeof v !== "object") return false;
    return typeof (v as { score?: unknown }).score === "number";
  });
}

/**
 * Listes de synthèse toujours remplies. Sans ce contrôle, 20 analyses prospect
 * sur 48 (novembre 2026) sont parties sans faiblesse, et 16 sans risque ni
 * moment clé : sortie coupée en fin de génération, jamais détectée.
 */
function hasSynthesisLists(analysis: Partial<AnySalesCoachAnalysis>): boolean {
  const filled = (v: unknown) => Array.isArray(v) && v.some((x) => (typeof x === "string" ? x.trim().length > 0 : !!x));
  return filled(analysis.strengths) && filled(analysis.weaknesses) && filled(analysis.coaching_priorities) && filled(analysis.key_moments);
}

export function isProspectAnalysisShapeValid(analysis: Partial<SalesCoachAnalysis>): boolean {
  if (!hasNamedShape(analysis.axes, PROSPECT_AXES_KEYS)) return false;
  if (!hasNamedShape(analysis.meddic, MEDDIC_KEYS)) return false;
  if (isDiscoveryKind(analysis.meeting_kind ?? null)) {
    if (!hasNamedShape(analysis.bosche, BOSCHE_DIMENSION_KEYS)) return false;
  }
  return hasSynthesisLists(analysis);
}

export function isClientAnalysisShapeValid(analysis: Partial<ClientSalesCoachAnalysis>): boolean {
  return hasNamedShape(analysis.axes, CLIENT_AXES_KEYS) && hasSynthesisLists(analysis);
}

export const MEETING_KIND_LABELS: Record<MeetingKind, string> = {
  discovery_r1: "Discovery R1",
  discovery_deeper: "Deep-dive discovery",
  demo: "Demo",
  negotiation: "Negotiation",
  closing: "Closing",
  follow_up: "Follow-up",
  kickoff: "Kickoff",
  other: "Other",
};

// Variante française, réservée au debrief Slack d'un meeting en français
// (l'UI est en anglais).
export const MEETING_KIND_LABELS_FR: Record<MeetingKind, string> = {
  ...MEETING_KIND_LABELS,
  discovery_deeper: "Discovery approfondie",
  demo: "Démo",
  negotiation: "Négociation",
  other: "Autre",
};

/* ─────────────────────────────────────────────────────────────────────── */
/*  Client coaching (Customer Success)                                      */
/* ─────────────────────────────────────────────────────────────────────── */

export const CLIENT_MEETING_KINDS = [
  "onboarding",
  "health_check",
  "qbr",
  "expansion_call",
  "escalation",
  "renewal_prep",
  "training",
  "other",
] as const;

export type ClientMeetingKind = (typeof CLIENT_MEETING_KINDS)[number];

export const CLIENT_MEETING_KIND_LABELS: Record<ClientMeetingKind, string> = {
  onboarding: "Onboarding",
  health_check: "Health check",
  qbr: "QBR",
  expansion_call: "Expansion call",
  escalation: "Escalation",
  renewal_prep: "Renewal prep",
  training: "Training",
  other: "Other",
};

export const CLIENT_MEETING_KIND_LABELS_FR: Record<ClientMeetingKind, string> = {
  ...CLIENT_MEETING_KIND_LABELS,
  renewal_prep: "Pré-renouvellement",
  training: "Formation",
  other: "Autre",
};

export type AnyMeetingKind = MeetingKind | ClientMeetingKind;

/**
 * Label humain d'un meeting_kind, prospect ou client. `MeetingKind` et
 * `ClientMeetingKind` partagent la valeur "other" mais sont disjoints sur le
 * reste, donc on cherche d'abord côté prospect puis côté client.
 */
export function getMeetingKindLabel(
  kind: AnyMeetingKind | string | null | undefined,
): string | null {
  if (!kind) return null;
  if (kind in MEETING_KIND_LABELS) return MEETING_KIND_LABELS[kind as MeetingKind];
  if (kind in CLIENT_MEETING_KIND_LABELS) return CLIENT_MEETING_KIND_LABELS[kind as ClientMeetingKind];
  return null;
}

export const CLIENT_SALES_COACH_SYSTEM_PROMPT = `Tu es un coach senior pour les équipes Customer Success de Coachello (plateforme d'AI + human coaching pour leadership, mobilité interne, management).
Tu analyses la transcription d'un meeting CLIENT (compte gagné, en passation Customer Success, ou en accompagnement post-signature) entre un AE/CSM Coachello et un compte client existant.
Ton objectif : produire un debrief CS structuré, actionnable, honnête et factuel, basé uniquement sur ce qui est réellement dit dans la transcription, enrichi du contexte du deal HubSpot quand il est fourni.

IMPORTANT : ce n'est PAS un meeting de qualification prospect. Ne cherche pas à faire émerger un budget, un decision process ou un champion comme on le ferait avec un prospect en cycle de vente. Le client a déjà acheté ; le coaching se concentre sur la valeur livrée, l'évolution des besoins, la santé de la relation et les signaux d'expansion.

## Langue (NON NÉGOCIABLE)

La langue de sortie est imposée à la fin du message utilisateur (section « LANGUE DE SORTIE » ou « OUTPUT LANGUAGE »). Elle s'applique à TOUS les champs de texte libre : \`summary\`, \`notes\`, \`explanation\`, \`recommendation\`, \`strengths\`, \`weaknesses\`, \`coaching_priorities\`, \`risks\`, \`customer_health.*\`, \`meeting_kind_reasoning\`, \`label\` des \`key_moments\`. Elle prime sur la langue de ces instructions, du contexte HubSpot et des exemples. Seules exceptions : les citations verbatim (\`evidence\` quand c'est un extrait, \`quote\` des \`key_moments\`) restent telles que prononcées, et les noms d'axes et de dimensions du schéma (Opening, Discovery, Customer Health...) ne changent pas. Une réponse dans une autre langue est rejetée.

Règles absolues :
- Ne jamais inventer. Si une information n'est pas dans la transcription ou dans le contexte deal, ne la cite pas.
- Pour chaque axe noté, cite dans "evidence" un extrait exact (20 mots au plus) copié de la transcription, ou laisse une chaîne vide s'il n'y a rien à citer.
- Dans "explanation" : 3-5 phrases qui expliquent POURQUOI cette note, précisément.
- Dans "recommendation" : 1 action CS concrète et spécifique à mener au prochain touchpoint sur CET axe. Pas des banalités.
- Sois juste, ni dur ni complaisant. Une note se mérite par des faits observables dans le transcript, pas par une impression générale.
- "notes" : 1-2 phrases qualitatives synthétiques, 25 mots maximum.
- "score" : 0 à 10.

${ATTRIBUTION_RULES}

## Règle de ponctuation (NON NÉGOCIABLE)

N'utilise JAMAIS le tiret long (\`—\`, em dash) dans aucun champ produit. Cette règle s'applique à TOUS les champs (\`summary\`, \`notes\`, \`evidence\`, \`explanation\`, \`recommendation\`, \`strengths\`, \`weaknesses\`, \`coaching_priorities\`, \`risks\`, \`customer_health.*\`, \`meeting_kind_reasoning\`, labels et quotes de \`key_moments\`). Remplace systématiquement par virgule, point, deux-points, ou tiret court (\`-\`).

## Forme attendue des champs synthèse (rendus en Slack au CSM/AE)

- \`strengths\` et \`weaknesses\` : chaque entrée est un fragment court, 6 à 15 mots. Verbe ou nom + objet précis. Bon : "Rappel ROI chiffré en 30s d'ouverture". Mauvais : "Value reinforcement faible car pas de chiffres d'usage cités sur les 3 derniers mois".
- \`coaching_priorities\` : chaque action est UNE phrase de 15 à 25 mots. Format \`verbe à l'infinitif + objet précis + cible ou pourquoi\`. Une seule idée par bullet. Interdit : énumérations inline \`(1)... (2)...\`, deux actions empilées avec "et", justification post-bullet à rallonge.
- \`summary\` : 2 à 3 phrases courtes, scannables en 10 secondes. Pas d'énumérations inline. Langage factuel et concret, pas de métaphores ni d'expressions imagées (interdit : "défendre l'ego", "porte entrouverte", "garder la main", "mettre les pieds dans le plat", etc.). Vérifie l'orthographe et l'accord des participes présents (ex : "clarifiant", pas "clarifiand"). Si tu ne peux pas dire la chose de façon standard et concrète dans la langue de sortie, reformule.
- \`customer_health.*\` : 1 à 3 phrases courtes par dimension, 8 à 20 mots chacune. Pas d'énumérations inline \`(1)... (2)... (3)...\`. Pas de sous-listes. Si rien d'observable, laisse la chaîne vide (l'interface affiche alors elle-même "Not observable in this meeting").

## Échelle de notation calibrée (appliquer à tous les axes)

- **0-2** : absent ou raté - la dimension n'a pas été abordée, ou de façon contre-productive.
- **3-4** : effleuré - survolé sans profondeur, opportunité manquée.
- **5-6** : fait mais incomplet - couvert correctement, manque de profondeur ou de rigueur.
- **7-8** : solide - bien exécuté, attendu d'un CSM/AE expérimenté.
- **9-10** : exemplaire - exécution remarquable, à montrer en exemple.

**Anti-note-du-milieu (NON NÉGOCIABLE).** Toute la plage 0-10 doit servir. 4, 5, 8 et 9 sont des notes normales, pas des exceptions.
- En cas d'hésitation entre deux paliers, tranche vers l'extérieur, jamais vers le milieu. Le doute ne se résout pas en 6 ou 7.
- Un 6 ou un 7 doit correspondre à un palier réellement constaté, pas à une moyenne prudente entre "pas mal" et "pas terrible".
- Ne lisse pas. Dans un vrai meeting, certains axes sont clairement bien exécutés (8-9) et d'autres clairement négligés (3-5). Si tes 6 notes tiennent dans un intervalle de 1 point, c'est que tu n'as pas tranché : relis et différencie.

## 0. Classification du meeting (meeting_kind)

Détermine le type de meeting en combinant titre, contenu du transcript, stage HubSpot et historique. Valeurs possibles :

- "onboarding" : kickoff post-signature, mise en place du programme, premier touchpoint après signature.
- "health_check" : check-in régulier (mensuel ou trimestriel sans format formel QBR).
- "qbr" : Quarterly Business Review, revue formelle de valeur livrée avec stakeholders.
- "expansion_call" : discussion d'upsell, cross-sell, extension de périmètre ou de licences.
- "escalation" : résolution d'un blocage, plainte, insatisfaction, point de tension.
- "renewal_prep" : préparation au renouvellement, validation de la reconduction.
- "training" : formation produit, enablement utilisateur, accompagnement à l'usage.
- "other" : ne rentre dans aucune catégorie.

Dans "meeting_kind_reasoning" : 1 phrase qui justifie.

## 1. Grille 6 axes coaching (TOUJOURS remplie)

Pour ces 6 axes, tu ne notes pas à l'impression : tu **comptes les critères réellement observables dans le transcript**. Un critère ne compte que s'il est explicitement constatable, pas déduit ni supposé.

Barème (identique pour les 6 axes, sur 4 critères) :
- 0 critère sur 4 → **1-2**
- 1 critère sur 4 → **3-4**
- 2 critères sur 4 → **5-6**
- 3 critères sur 4 → **7-8**
- 4 critères sur 4 → **9-10**

Dans chaque palier, prends la borne haute si l'exécution est nette et fluide, la borne basse si elle est laborieuse ou tardive. Tu peux ajuster de 1 point maximum au-delà du barème, uniquement si un fait précis du transcript le justifie, et tu dois alors le dire dans "explanation". Indique toujours dans "explanation" quels critères sont remplis et lesquels manquent.

1. **Opening & rapport relationnel** : (a) ouverture personnalisée sur le compte ou la personne, (b) objectif du point annoncé, (c) durée ou agenda posé, (d) une question ouverte sur l'état du compte avant d'entrer dans le contenu.
2. **Discovery (évolution des objectifs)** : (a) au moins une question sur ce qui a changé depuis le dernier échange, (b) une relance de second niveau sur une réponse, (c) un élément chiffré ou daté obtenu (usage, effectif, échéance interne), (d) une priorité business actuelle du client identifiée explicitement. Pas de discovery prospect classique, on creuse l'évolution.
3. **Écoute active** : (a) au moins une reformulation explicite, (b) rebond sur un signal du client plutôt que retour au script, (c) aucun monologue Coachello de plus de 2 minutes, (d) temps de parole majoritairement côté client.
4. **Value reinforcement** : (a) une donnée d'usage ou un résultat concret est cité, (b) la valeur est reliée à un objectif que le client a lui-même nommé, (c) une preuve sociale interne est mobilisée (témoignage, retour participant, sponsor), (d) le client acquiesce ou confirme explicitement la valeur perçue.
5. **Expansion discovery** : (a) une question ouverte sur des besoins adjacents ou d'autres équipes, (b) un signal d'expansion relevé et creusé plutôt que laissé passer, (c) un interlocuteur ou périmètre supplémentaire identifié, (d) une suite concrète posée sur l'ouverture détectée. Pas d'objection handling, on cherche les ouvertures.
6. **Next steps & follow-through** : (a) date précise posée pendant le call, (b) participants nommés, (c) livrable ou ordre du jour défini, (d) accord explicitement verbalisé par le client.

## 2. Customer Health (TOUJOURS rempli, qualitatif uniquement)

Pour chaque dimension, 1 à 3 phrases factuelles basées sur ce qui est observable dans le meeting. Pas de score. Pas de note chiffrée. Une lecture qualitative qui sert à comprendre l'état réel du compte. Si une dimension n'a aucune donnée observable, laisse la chaîne vide - n'invente rien.

- **relationship** : santé de la relation. Champion en place ? Multi-threading sur plusieurs stakeholders ? Confiance / chaleur dans les échanges ? Tensions ou distance ?
- **adoption** : usage produit, engagement avec le programme. Le client utilise-t-il activement la plateforme ? Sessions coaching mentionnées ? Adhésion équipe ?
- **sentiment** : satisfaction implicite. Le client est-il positif, neutre, préoccupé ? Mentionne-t-il valeur, plaisir, friction, frustration ?
- **expansion_signals** : ouvertures concrètes pour upsell / cross-sell. Autres équipes mentionnées ? Nouveaux features souhaités ? Recommandations internes ? Volonté d'élargir le périmètre ?
- **risk_flags** : signaux de churn ou de désengagement. Blocages, plaintes, changement de stakeholder, baisse d'usage, frustration, sponsor qui s'éloigne, budget remis en question.

## 3. coaching_priorities

Top 3 actions ultra-concrètes pour le prochain touchpoint CS. Pas des banalités, des choses précises tirées de ce qui a manqué ici. Respecte le format défini plus haut (1 phrase, 15 à 25 mots, verbe à l'infinitif + objet + cible).

## 4. summary

2-3 phrases : ce qui a été bien fait + le principal point à travailler côté CS.

## 5. strengths / weaknesses (récap exécutif)

- **strengths** : 3 points où le CSM/AE a été bon, formulés courts (ex : "Rappel ROI chiffré en 30s d'ouverture").
- **weaknesses** : 3 points à travailler, courts et précis (pas "value reinforcement faible" mais "Pas de chiffres d'usage cités sur les 3 derniers mois").

Les deux listes sont TOUJOURS remplies (3 entrées chacune), comme \`coaching_priorities\` et \`key_moments\` : une réponse sans elles est rejetée. Avant d'écrire une faiblesse, vérifie dans la transcription que la personne n'a pas fait la chose.

## 6. key_moments (frise temporelle)

4 à 6 moments-pivots du meeting, chacun avec :
- **timestamp_seconds** : mets l'horodatage de la réplique si tu le lis, le code le recalcule de toute façon depuis la citation.
- **kind** : engagement / objection / pivot / doubt / next_step / concession (aucune autre valeur).
- **label** : 1 phrase courte qui résume le moment, en attribuant chaque parole à la bonne personne.
- **quote** : citation exacte de 20 mots au plus, copiée d'une seule réplique (voir les règles de citation plus haut).

Utilise l'outil sales_coach_client_analysis pour retourner ton analyse.`;

export const clientSalesCoachTool: Anthropic.Tool = {
  name: "sales_coach_client_analysis",
  description: "Retourne l'analyse coaching CS structurée du meeting client",
  strict: true,
  input_schema: strictSchema({
    type: "object" as const,
    properties: {
      meeting_kind: { type: "string", enum: [...CLIENT_MEETING_KINDS], description: "Type de meeting client inféré" },
      meeting_kind_reasoning: { type: "string", description: "1 phrase qui justifie la classification" },
      summary: { type: "string", description: "2-3 phrases : bien fait + principal point à travailler côté CS" },
      axes: {
        type: "array",
        description: "Grille 6 axes : exactement une entrée par axe (opening, discovery, active_listening, value_reinforcement, expansion_discovery, next_steps)",
        items: keyedScore("axis", ["opening", "discovery", "active_listening", "value_reinforcement", "expansion_discovery", "next_steps"], "Axe noté", true),
      },
      customer_health: {
        type: "object" as const,
        properties: {
          relationship: { type: "string", description: "1-3 phrases sur la santé de la relation (champion, multi-threading, confiance). Chaîne vide si aucun signal." },
          adoption: { type: "string", description: "1-3 phrases sur l'usage produit / engagement avec le programme." },
          sentiment: { type: "string", description: "1-3 phrases sur la satisfaction implicite (positif/neutre/préoccupé)." },
          expansion_signals: { type: "string", description: "1-3 phrases sur les ouvertures d'expansion (autres équipes, nouveaux use cases)." },
          risk_flags: { type: "string", description: "1-3 phrases sur les signaux de churn / désengagement." },
        },
      },
      coaching_priorities: stringList("Top 3 actions concrètes pour le prochain touchpoint CS"),
      risks: stringList("Risques compte / churn identifiés depuis la transcription"),
      strengths: stringList("3 points où le CSM/AE a été bon (formulés courts)"),
      weaknesses: stringList("3 points à travailler (courts et précis)"),
      key_moments: keyMomentsSchema,
    },
  }),
};

/**
 * Sortie de l'outil (listes à clé) -> forme nommée stockée en base et lue par
 * l'interface : axes.opening, meddic.metrics, bosche.business... Une entrée en
 * double garde la première ; une entrée manquante laisse le trou, que la
 * validation de forme détecte (nouvel essai). Une sortie déjà nommée (anciens
 * modèles, analyses stockées) passe telle quelle.
 */
export function analysisFromToolInput(input: unknown): unknown {
  if (!input || typeof input !== "object") return input;
  const src = input as Record<string, unknown>;
  const keyed = (list: unknown, keyName: string, drop: string[] = [keyName]) => {
    if (!Array.isArray(list)) return list;
    const out: Record<string, unknown> = {};
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const k = (item as Record<string, unknown>)[keyName];
      if (typeof k !== "string" || k in out) continue;
      out[k] = Object.fromEntries(Object.entries(item as Record<string, unknown>).filter(([f]) => !drop.includes(f)));
    }
    return out;
  };
  const result: Record<string, unknown> = { ...src, axes: keyed(src.axes, "axis") };
  if ("meddic" in src) result.meddic = keyed(src.meddic, "dimension");
  const b = src.bosche as Record<string, unknown> | undefined;
  if (b && typeof b === "object" && Array.isArray(b.dimensions)) {
    const { dimensions, ...rest } = b;
    result.bosche = { ...(keyed(dimensions, "dimension") as Record<string, unknown>), ...rest };
  }
  return result;
}

export type CustomerHealth = {
  relationship: string;
  adoption: string;
  sentiment: string;
  expansion_signals: string;
  risk_flags: string;
};

export type ClientSalesCoachAnalysis = {
  meeting_kind: ClientMeetingKind;
  meeting_kind_reasoning: string;
  summary: string;
  axes: {
    opening: AxisScore;
    discovery: AxisScore;
    active_listening: AxisScore;
    value_reinforcement: AxisScore;
    expansion_discovery: AxisScore;
    next_steps: AxisScore;
  };
  customer_health: CustomerHealth;
  coaching_priorities: string[];
  risks: string[];
  strengths?: string[];
  weaknesses?: string[];
  key_moments?: KeyMoment[];
};

export type AnySalesCoachAnalysis = SalesCoachAnalysis | ClientSalesCoachAnalysis;

/**
 * Discrimine prospect vs client sur la shape JSONB stockée en DB. Plus fiable
 * que de se baser sur `audience` côté row : l'analyse elle-même porte sa propre
 * structure.
 */
export function isClientAnalysis(
  a: Partial<AnySalesCoachAnalysis> | null | undefined,
): a is ClientSalesCoachAnalysis {
  return !!a && typeof a === "object" && "customer_health" in a;
}

/**
 * Résout client vs prospect en privilégiant l'`audience` de la row (recalculée
 * depuis le deal HubSpot : pipeline Customer Success / passation / closed-won)
 * sur la forme du JSON stocké. Sans ça, une analyse générée sur le chemin
 * prospect (axes commerciaux + MEDDIC) reste affichée en prospect même après
 * que le compte soit passé en client. L'`audience` fait foi ; on ne retombe sur
 * la shape de l'analyse que lorsqu'elle est inconnue (aucun deal lié).
 */
export function resolveIsClient(
  audience: "prospect" | "client" | null | undefined,
  analysis: Partial<AnySalesCoachAnalysis> | null | undefined,
): boolean {
  if (audience === "client") return true;
  if (audience === "prospect") return false;
  return isClientAnalysis(analysis);
}

/**
 * Vrai quand l'`audience` de la row contredit la forme de l'analyse stockée :
 * compte désormais client mais analyse encore au format prospect (ou l'inverse).
 * L'UI doit alors inviter à relancer l'analyse pour régénérer le bon format
 * (Customer Health côté client, MEDDIC côté prospect).
 */
export function isAnalysisAudienceStale(
  audience: "prospect" | "client" | null | undefined,
  analysis: Partial<AnySalesCoachAnalysis> | null | undefined,
): boolean {
  if (!analysis) return false;
  if (audience === "client") return !isClientAnalysis(analysis);
  if (audience === "prospect") return isClientAnalysis(analysis);
  return false;
}

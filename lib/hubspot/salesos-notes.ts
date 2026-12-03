// Notes HubSpot publiées par CoachelloHQ après un call (lib/sales-coach/call-publish.ts).
//
// Elles résument ce que CoachelloHQ sait déjà : ce ne sont PAS des échanges avec
// le prospect. Tout contexte IA qui lit les notes d'un deal doit les ignorer,
// sinon le score se nourrirait de son propre récap. Module PUR.

/** Début de chaque note : sert de titre et de marqueur. Ne pas changer sans migrer les notes existantes. */
export const SALESOS_NOTE_TITLE = "CoachelloHQ recap";

/** true si ce corps de note (HTML, texte ou aperçu HubSpot) a été écrit par CoachelloHQ. */
export function isSalesOsNote(body: string | null | undefined): boolean {
  if (!body) return false;
  const start = body.slice(0, 400).replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
  return start.startsWith(SALESOS_NOTE_TITLE);
}

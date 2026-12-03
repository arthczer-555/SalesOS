/**
 * Nom d'entreprise tiré du nom du deal, coupé seulement sur un séparateur
 * entouré d'espaces : "Helpline - New Deal" -> "Helpline", mais "Saint-Gobain
 * - Renewal" -> "Saint-Gobain" (l'ancienne regex donnait "Saint"). Module PUR.
 */
export function companyFromDealName(dealname: string | null | undefined): string {
  return (dealname ?? "").split(/\s+[-–—|/]\s+/)[0].trim();
}

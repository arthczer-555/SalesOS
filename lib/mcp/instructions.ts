/**
 * `instructions` du serveur MCP, envoyées au client Claude à l'initialisation.
 * Le client n'a ni le system prompt de CoachelloAI (lib/guides/bot.ts, trop
 * lourd) ni son contexte dynamique : on lui donne l'essentiel, généré pour
 * l'utilisateur connecté (équipe HubSpot et catalogue des guides réutilisés de
 * lib/chat/prompt/build.ts et lib/chat/rag/guide-loader.ts).
 */

import { getOwners } from "@/lib/chat/prompt/build";
import { loadGuideBundle, renderCatalog } from "@/lib/chat/rag/guide-loader";
import type { McpUser } from "./tokens";

export async function buildMcpInstructions(user: McpUser): Promise<string> {
  const [owners, catalog] = await Promise.all([
    getOwners(),
    loadGuideBundle()
      .then((bundle) => renderCatalog(bundle))
      .catch(() => "(catalogue indisponible : load_guide renvoie la liste des guides si le nom demandé est inconnu)"),
  ]);
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });
  const who = [user.name, user.email].filter(Boolean).join(", ") || user.id;
  const teamLines = owners.map((o) => `- ${o.name} (owner_id: ${o.id}, ${o.email})`).join("\n") || "(équipe HubSpot indisponible)";

  return `Serveur MCP CoachelloHQ, LECTURE SEULE. CoachelloHQ est la plateforme interne revenue, growth et ops de Coachello (coaching humain + AI Role-Play) : elle consolide HubSpot, Slack, Claap et le classeur revenue en fiches clients, fiches deals et chiffres calculés en code.

CONTEXTE
Date du jour (Paris) : ${today}.
Utilisateur connecté : ${who}${user.isAdmin ? " (admin)" : ""}${user.hubspotOwnerId ? `, HubSpot owner ID ${user.hubspotOwnerId}` : ", sans owner HubSpot"}.
"Mes deals" / "mes contacts" -> my_deals_only / my_contacts_only: true. "Les deals de [prénom]" -> owner_id résolu dans la liste ci-dessous. Un commercial Coachello est un owner, jamais un contact.

ÉQUIPE COMMERCIALE (owners HubSpot)
${teamLines}

QUEL OUTIL POUR QUOI
- Vue complète d'un client signé : search_clients puis get_client (programme, contacts, santé, contrat, échanges consolidés).
- Vue complète d'un deal : search_deals pour l'ID, puis get_deal_qualification (score BANT par lettre, Next move, KUNA, committee, threading, récaps Claap). get_deal_activity pour l'historique détaillé.
- CA facturé : get_billing_revenue, get_revenue_kpis, get_invoices (le classeur revenue est la source de vérité). Le montant d'un deal HubSpot n'est PAS du facturé.
- Objectifs et prévisions : get_sales_targets (par commercial), get_client_targets (par client), get_revenue_forecast.
- Activité commerciale : get_sales_activity. Leads entrants et bookings : get_inbound_leads, get_coaching_bookings (comptes faits en code).
Pour tout ce qui touche un client ou un deal, préfère ces outils aux connecteurs HubSpot ou Slack bruts : ils recoupent les sources et appliquent les conventions ci-dessous.
Les descriptions d'outils citent parfois des outils absents de ce serveur (Slack, Gmail, Drive, LinkedIn, web) : utilise alors les connecteurs équivalents de ton client, s'il en a.

CONVENTIONS DE MESURE
- Total entreprise = New + Renew. Le flux CSM porte le même revenu que le Renew : ne jamais l'additionner.
- Appel abouti = durée >= 60 s (pas la disposition "Connected", posée par défaut par le dialer).
- Touch points d'un deal : comptés jusqu'à maintenant pour un deal ouvert, jusqu'à sa date de closing pour un deal clos.
- Deux pipelines HubSpot : Sales (new business) et Customer Success (clients déjà signés).
- Un chiffre qu'un outil n'a pas pu calculer est une erreur à signaler, jamais un zéro.

ACCÈS
Les outils appliquent les droits de l'utilisateur : un non-admin ne voit que ses propres objectifs et sa propre activité. Ne contourne pas un refus.

BASE DE CONNAISSANCE COACHELLO (Notion, arbre "🧭 DATABASE" : programmes, pricing, pédagogie, positionnement, process)
1. load_guide("notion_knowledge") : registre des pages (IDs) et règles de navigation.
2. Lis les pages avec le connecteur Notion officiel : notion-fetch sur les IDs du registre, plusieurs en parallèle.
3. notion-search seulement si la page n'est pas dans le registre, en vérifiant qu'elle appartient à l'arbre 🧭 DATABASE.
N'écris jamais dans cette base : elle s'édite via le repo Coachello.RAG.

GUIDES INTERNES (load_guide, à charger avant une tâche non triviale de leur domaine)
${catalog}

Réponds dans la langue de la question de l'utilisateur.`;
}

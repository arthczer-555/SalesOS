# Plan : serveur MCP CoachelloHQ (lecture seule)

> Exposer les données de CoachelloHQ comme serveur MCP, pour qu'un client Claude (Claude Code,
> Claude.ai, Claude Desktop) les interroge directement, sans ouvrir l'app.
> **Lecture seule, sans CoachelloAI. La base de connaissance Notion se lit via le connecteur Notion
> officiel, guidée par la carte que sert notre MCP.**
> Statut (2026-11-25) : **V0 construite et testée en local** (protocole complet sur les vraies données,
> 25 outils, refus des outils hors liste). Reste : appliquer la migration `mcp_tokens.sql`, déployer,
> créer un jeton dans /settings et brancher Claude Code. V1 (OAuth) non commencée.
> Écart avec le plan : le guide `notion_knowledge` avait un préambule propre à CoachelloAI (outils
> `notion_fetch` maison) ; le MCP sert une variante (`mcpBody`) adaptée au connecteur officiel (§4).

## 1. Objectif et périmètre

- Lire depuis Claude les données que CoachelloHQ consolide ou calcule : fiches clients et deals
  (dispersées dans HubSpot, Slack, Claap, sheets), revenue et forecast, AE Activity, KUNA, deals
  perdus à relancer, factures, pot d'équipe, leads entrants, meetings Claap.
- Donner à Claude la carte de la base de connaissance Coachello (Notion) et les guides internes.

**Hors périmètre (décisions du 2026-11-25)**
- **Aucune action** : pas d'envoi Slack, pas d'écriture HubSpot, pas de campagne ni d'agent. Peu
  utile au regard du risque, d'autant que le hook `mcp__*` -> allow de Claude Code supprimerait
  toute confirmation côté client.
- **Pas de CoachelloAI** (pas d'outil `ask_coachelloai`) : le Claude client raisonne lui-même sur
  les outils bruts. Ça évite un second LLM, la clé Claude de l'utilisateur et le passage par
  `chat_jobs`.

## 2. Pourquoi c'est peu coûteux

- `lib/chat/tools/registry.ts` contient déjà ~47 outils au format Anthropic (`name`, `description`,
  `input_schema` en JSON Schema) et un dispatcher `executeTool(name, input, ctx)`. Un outil MCP a la
  même forme : la conversion est mécanique.
- La règle d'accès est dans les outils (`lib/chat/tools/viewer.ts`) : avec le bon `userId` dans le
  `ToolContext`, un non-admin voit exactement ce qu'il voit dans CoachelloAI.
- Le contexte dynamique du chat (équipe HubSpot, catalogue des guides) existe déjà dans
  `lib/chat/prompt/build.ts` : on le réutilise pour les `instructions` du serveur (§5).
- Les nouveaux modules ajoutés en fin de `MODULES` arrivent dans le MCP sans travail (cf. §3).

## 3. Outils exposés

**Règle de filtrage** (dans `lib/mcp/tools.ts`) : tous les outils de `MODULES`, moins deux listes.

1. **Modules exclus** (`MCP_EXCLUDED_MODULES`) :
   - `slackTools`, `gmailTools`, `driveTools` : doublons des connecteurs Claude.ai. Les données
     Slack utiles par client ou deal arrivent déjà consolidées via `get_client` et
     `get_deal_qualification`, et les flux calculés via `get_inbound_leads` / `get_coaching_bookings`.
   - `notionTools` : la lecture passe par le connecteur Notion officiel (§4).
   - `webTools` : recherche web native du client Claude.
   - `linkedinTools` : coûte des crédits BrightData à chaque appel.
2. **Outils d'écriture exclus** (`WRITE_TOOLS`) : aujourd'hui `send_slack_message` seul (déjà
   écarté avec le module Slack, mais la liste protège contre un futur outil d'écriture ajouté dans
   un module exposé). Le set `BLOCKED_TOOLS` de `lib/agents/tools.ts` existe déjà : le déplacer dans
   `registry.ts` sous le nom `WRITE_TOOLS`, partagé par les agents et le MCP. Règle à écrire en
   commentaire à côté de `MODULES` : tout futur outil d'écriture doit y être déclaré.

**Le module HubSpot reste exposé.** Ses outils sont la lecture HubSpot "à la SalesOS" : pipeline
compact en un appel, activité d'un deal ou d'un contact fusionnée (notes, emails, appels, réunions),
filtres `my_deals_only` / `owner_id` résolus avec l'owner de l'utilisateur. C'est plus simple pour
Claude que de recomposer un deal à partir des objets bruts du connecteur HubSpot officiel. Ils
supposent l'équipe HubSpot connue du modèle : elle est fournie dans les `instructions` (§5).

Pourquoi exclure plutôt qu'autoriser : les modules ajoutés récemment sont tous propres à
CoachelloHQ (clients, invoices, revenue-plan...). Avec une liste d'exclusion, la règle "chaque
feature dans les Agents" du `CLAUDE.md` alimente aussi le MCP, sans étape en plus.

`AGENT_ONLY_MODULES` (`get_improvement_plan`) n'est pas dans `MODULES` : exclu d'office.

**Résultat en V0 (25 outils)**

| Domaine | Outils |
|---|---|
| Deals | `search_deals`, `get_deals`, `get_deal_activity`, `get_deal_contacts`, `get_deal_qualification` (fiche deal consolidée : score, Next move, Path to close, KUNA, committee, threading, récaps Claap), `get_lost_deals_to_reopen` |
| Contacts et entreprises | `search_contacts`, `get_contact_details`, `get_contact_activity`, `get_companies` |
| Clients | `search_clients`, `get_client` (fiche client consolidée), `get_invoices` |
| Revenue | `get_revenue_kpis`, `get_billing_revenue`, `get_client_targets`, `get_sales_targets`, `get_revenue_forecast` |
| Activité commerciale | `get_sales_activity` |
| Flux Slack calculés | `get_inbound_leads`, `get_coaching_bookings` |
| Claap (pas de connecteur Claude) | `search_claap_meetings`, `get_claap_meeting_transcript` |
| Équipe | `get_team_pot` |
| Guides et carte Notion | `load_guide` |

Toutes les définitions portent l'annotation MCP `readOnlyHint: true`.

Point d'attention : certaines descriptions renvoient à des outils non exposés (ex. `notion_fetch`
dans `load_guide`, `get_slack_channel_history`). À relire en V0, mais sans réécrire les
descriptions du registre (elles servent aussi CoachelloAI et le cache) : la correspondance est
donnée dans les `instructions`.

## 4. Base de connaissance Notion : connecteur officiel + carte servie par notre MCP

**La carte est déjà documentée, il n'y a rien à réécrire.** Le registre des pages (IDs) et les
règles de navigation vivent dans `Coachello.RAG/AGENT_GUIDE.md`, servi comme pack
`notion_knowledge` par `load_guide` (chargé depuis GitHub, avec snapshot de secours en base). Notre
MCP expose `load_guide` : il sert la carte, le connecteur officiel lit les pages.

**Procédure donnée dans les `instructions`**
1. `load_guide("notion_knowledge")` pour obtenir le registre.
2. Lire les pages visées avec le connecteur Notion officiel (`notion-fetch` sur l'ID du registre),
   plusieurs en parallèle.
3. `notion-search` seulement si la page n'est pas dans le registre, en vérifiant qu'elle appartient
   à l'arbre 🧭 DATABASE.

`AGENT_GUIDE.md` est écrit pour un agent local avec le connecteur officiel (`notion-fetch`).
`guide-loader.ts` lui ajoute pour CoachelloAI un préambule qui le ramène à nos outils
(`notion_fetch`). **Fait** : en surface MCP, `load_guide` sert une variante (`mcpBody`, préambule
`NOTION_KNOWLEDGE_ADAPTER_MCP`) : connecteur officiel, lecture seule, mode LECTURE résumé quand
les fichiers `modes/*.md` ne sont pas accessibles. Rien à changer dans Coachello.RAG.

**Pourquoi le connecteur officiel plutôt que nos outils Notion**
- Zéro code et pas de doublon : le connecteur est déjà branché dans Claude.ai.
- Chacun lit avec ses propres droits Notion, au lieu de ceux de l'intégration.

**Limites assumées**
- Le connecteur voit tout le workspace accessible à l'utilisateur : la recherche est plus bruitée,
  d'où la lecture par ID du registre en premier.
- Il peut écrire avec les droits de l'utilisateur. La règle "la connaissance s'édite via le repo
  Coachello.RAG" n'est plus garantie techniquement : elle devient une consigne des `instructions`.
- Plan B si un membre de l'équipe n'a pas le connecteur Notion : retirer `notionTools` des
  exclusions (une ligne), nos outils sont en lecture seule et limités aux pages partagées avec
  l'intégration.

## 5. `instructions` du serveur

Le Claude client n'a ni le system prompt de CoachelloAI (`lib/guides/bot.ts`, ~23 ko, trop lourd),
ni son contexte dynamique. Le serveur étant authentifié, les `instructions` sont générées au
handshake, pour l'utilisateur connecté (`lib/mcp/instructions.ts`) :

- **Contexte** (réutilise `lib/chat/prompt/build.ts`, à exporter) : date du jour, utilisateur
  connecté et son owner_id HubSpot, équipe commerciale (`getOwners()`, nom -> owner_id), règles
  "mes deals" -> `my_deals_only`, "les deals de X" -> `owner_id`, un commercial est un owner et pas
  un contact.
- **Catalogue des guides** (`renderCatalog(bundle)`) : `load_guide` y renvoie ("catalogue de ton
  system prompt").
- **Quel outil pour quoi** : vue complète d'un client -> `get_client` ; d'un deal ->
  `get_deal_qualification` (après `search_deals` pour l'ID) ; CA facturé -> `get_billing_revenue`
  (le montant d'un deal n'est pas du facturé). Préférer ces outils aux connecteurs HubSpot et Slack
  bruts pour tout ce qui touche un client ou un deal.
- **Conventions contre-intuitives du README** : taux de conversation basé sur la durée d'appel,
  touches bornées à la date de closing, total entreprise = New + Renew sans le CSM, deux pipelines
  HubSpot (Sales vs Customer Success).
- **Règle d'accès** : un non-admin ne voit que ses données.
- **Notion** : procédure du §4, correspondance des noms d'outils, pas d'écriture dans la base de
  connaissance.

## 6. Architecture technique

- Dépendance : `@modelcontextprotocol/sdk`. Utiliser le `Server` bas niveau (accepte du JSON Schema
  brut), pas `McpServer` (qui attend du zod).
- Route `app/api/mcp/route.ts`, transport Streamable HTTP **sans état** et réponses JSON (pas de SSE
  long, incompatible avec une fonction sync Netlify).
- `tools/list` : définitions filtrées (§3), `input_schema` renommé en `inputSchema`.
- `tools/call` :
  - refuse tout nom hors de la liste filtrée (ne pas se fier à `tools/list`) ;
  - construit le `ToolContext` : `userId`, `userOwnerId` (`users.hubspot_owner_id`), `userEmail`,
    `surface: "mcp"`, `onProgress` vide, `onSource` qui collecte les sources et les ajoute en fin de
    résultat ;
  - appelle `executeTool`.
- `lib/chat/tools/types.ts` : `surface?: "agent" | "mcp"`.
- `middleware.ts` : ajouter `/api/mcp(.*)` aux routes publiques (auth faite dans le handler, même
  idiome que les crons et webhooks).
- **Timeout** : `Promise.race` à ~22 s autour de `executeTool`, qui renvoie "Délai dépassé : réduis
  la période ou cible un client ou un deal précis" plutôt qu'une erreur 502 muette. À mesurer en V0
  sur les outils lourds (`get_deals`, `get_deal_qualification`, `get_claap_meeting_transcript`,
  `get_sales_activity`, `get_client`).

## 7. Authentification

**V0 : jetons personnels** (suffit pour Claude Code)
- Table `mcp_tokens` : `id`, `user_id`, `token_hash` (sha256), `label`, `created_at`,
  `last_used_at`, `expires_at` (90 jours), `revoked_at`.
- Génération et révocation dans /settings, jeton affiché une seule fois (préfixe `chq_`).
- Requête : `Authorization: Bearer chq_...` -> hash -> `users` -> `ToolContext`.
- Branchement : `claude mcp add --transport http coachellohq https://<site>/api/mcp --header "Authorization: Bearer chq_..."`.

**V1 : OAuth** (connecteur Claude.ai et Desktop pour l'équipe)
- Clerk comme fournisseur OAuth : vérifier sur la doc Clerk le support MCP (enregistrement dynamique
  des clients, metadata `/.well-known/oauth-protected-resource`).
- Connecteur ajouté une fois par l'Owner du workspace Claude, puis chaque membre se connecte avec
  son compte CoachelloHQ.

**Sécurité**
- Un jeton donne accès à toutes les données de son utilisateur (tout, pour un admin : factures,
  pot, objectifs, pipeline). Hash seul en base, expiration, révocation, `last_used_at` visible dans
  /settings.
- La règle `viewer` ne change pas : elle reste appliquée dans les outils.
- Les données partent vers le compte Claude de l'utilisateur, même fournisseur que CoachelloAI.

## 8. Étapes

**V0 : toi seul, dans Claude Code (~1 jour)** : construite le 2026-11-25
1. ✅ `WRITE_TOOLS` dans `registry.ts` (remplace `BLOCKED_TOOLS` des agents), `surface: "mcp"`.
2. ✅ `lib/mcp/tools.ts` (filtrage §3) et `lib/mcp/instructions.ts` (§5).
3. ✅ Migration `mcp_tokens.sql` écrite, carte "Claude (MCP)" dans /settings (créer, révoquer).
   ⏳ Migration à appliquer dans Supabase.
4. ✅ `lib/mcp/server.ts` + route `app/api/mcp/route.ts` + exception dans `middleware.ts` + timeout.
5. ✅ Test local (protocole complet, vraies données) : `initialize` 1,6 s à froid (instructions
   ~8k caractères), outils 0,2 à 1 s (`get_team_pot`, `search_clients`, `search_deals`,
   `get_deal_qualification`), `send_slack_message` et `notion_fetch` refusés, 401 sans jeton,
   503 qui nomme la migration tant que la table manque.
   ⏳ Après déploiement : `claude mcp add`, une question par domaine du tableau §3, une question de
   connaissance (carte via `load_guide` puis lecture via le connecteur Notion), temps en prod.

**V1 : équipe (~1 jour)**
1. OAuth Clerk, connecteur Claude.ai.
2. ✅ (fait avec la V0) README (section Serveur MCP) et checklist "nouvelle feature" du
   `CLAUDE.md` (un outil d'écriture va dans `WRITE_TOOLS`, module générique dans
   `MCP_EXCLUDED_MODULES`).

## 9. Questions ouvertes

- Toute l'équipe a-t-elle le connecteur Notion dans Claude.ai ? Sinon, plan B du §4.
- Même question pour Slack, Gmail et Drive : sans connecteur, exposer aussi ces modules en lecture
  (`send_slack_message` reste exclu par `WRITE_TOOLS`).
- LinkedIn : l'ouvrir ou non, vu le coût BrightData par appel.

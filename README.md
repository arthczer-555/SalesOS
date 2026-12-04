# CoachelloHQ - plateforme interne revenue, growth & ops de Coachello

**Catégorie : Pro** (Coachello)

Plateforme interne de Coachello pour le sales, l'account management, le marketing et les ops, avec l'agent IA **CoachelloAI** (web + Slack). Connectée à HubSpot, Slack, Gmail, Google Calendar, Google Drive, Google Analytics 4, Google Search Console, WordPress, Claap, Tavily, Bright Data et le web. Propulsée par Claude (Anthropic) pour l'IA.

> **Renommage (2026-10-01)** : SalesOS est devenu **CoachelloHQ** (l'app) et CoachelloGPT est devenu **CoachelloAI** (l'agent, web et bot Slack `@CoachelloAI`), pour couvrir tout le cycle revenue (sales, AM, marketing, ops). Seuls le repo GitHub (et donc le dossier local du clone), le domaine `coachello-sales.netlify.app` et la zone Bright Data `salesos_serp` (identifiant côté Bright Data, voir [lib/brightdata/serp.ts](lib/brightdata/serp.ts)) gardent l'ancien nom.

> **Document de passation** — Décrit l'intégralité du projet : modules, architecture, base de données, intégrations externes, cron jobs, et comment modifier chaque partie.

---

## Table des matières

1. [Modules & fonctionnalités](#1-modules--fonctionnalités)
2. [Stack technique](#2-stack-technique)
3. [Intégrations externes & clés API](#3-intégrations-externes--clés-api)
4. [Variables d'environnement](#4-variables-denvironnement)
5. [Structure du projet](#5-structure-du-projet)
6. [Pages (interface utilisateur)](#6-pages-interface-utilisateur)
7. [API Routes (backend)](#7-api-routes-backend)
8. [Librairies (lib/)](#8-librairies-lib)
9. [Schéma base de données Supabase](#9-schéma-base-de-données-supabase)
10. [Cron jobs & fonctions planifiées](#10-cron-jobs--fonctions-planifiées)
11. [Webhooks entrants](#11-webhooks-entrants)
12. [Architecture & flux principaux](#12-architecture--flux-principaux)
13. [Lancer en local](#13-lancer-en-local)
14. [Déploiement](#14-déploiement)
15. [Ajouter un utilisateur](#15-ajouter-un-utilisateur)
16. [Modifier les fonctionnalités](#16-modifier-les-fonctionnalités)

---

## 1. Modules & fonctionnalités

### CoachelloAI — Agent IA (`/chat`)
Agent conversationnel unique, architecture **"manifest"** (2026-07-21, plan : [__documentation/coachello-gpt-rag-plan.md](__documentation/coachello-gpt-rag-plan.md)) : un socle court + un catalogue de guides, et l'agent charge lui-même les guides détaillés via l'outil `load_guide` selon la question. Deux fonctionnements, croisables dans une même réponse :
- **Sales** : HubSpot (contacts, deals, entreprises), **fiches clients CoachelloHQ** (table `clients` : programme, contacts, objectifs, points de vigilance, santé), Slack, Gmail, Google Drive, sheet revenue (source de vérité CA), LinkedIn (Bright Data), Claap (meetings + transcripts), web (Tavily)
- **Connaissance Coachello** : base Notion `🧭 DATABASE` (programmes, pricing, pédagogie, positionnement, finance) en **lecture seule stricte** ; l'écriture Notion reste locale (repo `Coachello.RAG`)

Le cerveau (socle + packs sales + guide Notion) vit dans le repo GitHub privé `Coachello.RAG` (`coachellohq/socle.md`, `coachellohq/packs/*.md`, `AGENT_GUIDE.md`), fetché avec cache 5 min + snapshot DB de secours ([lib/chat/rag/guide-loader.ts](lib/chat/rag/guide-loader.ts)). **Pièces jointes** : PDF/images (natifs Claude), xlsx, docx, csv, txt, md (upload via trombone, table `chat_attachments`). **Sources consultées** (pages Notion, meetings Claap, fichiers Drive...) émises en temps réel vers le front (colonne `chat_jobs.sources`). Prompt caching Anthropic (socle + tools + historique). Historique conversations en DB, instructions perso par utilisateur via `/prompt`, modèle configurable (défaut : Sonnet). **Une URL par conversation** : `/c/<id>` (bookmarkable, résiste au refresh, l'URL suit la conversation ouverte via `history.replaceState`). Partager = envoyer ce lien, il n'y a rien à activer : l'auteur y retrouve son chat complet et continue d'écrire, un autre membre l'ouvre en **lecture seule**. Le lien **exige une session CoachelloHQ** (middleware Clerk) : lisible par tout collègue connecté, par personne d'autre, et son contenu est live.

**Fiche client** : `search_clients` / `get_client` ([lib/chat/tools/clients.ts](lib/chat/tools/clients.ts)) lisent la table `clients` en lecture seule, la même donnée que l'onglet [Clients](app/clients/). Sur un compte signé, la fiche agrège déjà HubSpot + meetings Claap + sheet revenue : une question de **détail** ("le contact RH chez X", "la date de kickoff") se répond en **un seul appel, sans croiser ni charger de guide**. Les 6 sections du brief sont adressables une par une (`general_info`, `program_scope`, `goals`, `org`, `history`, `planning`) pour ne pas payer 4 k tokens sur une question factuelle ; `program_scope` renvoie un objet par programme du compte avec les champs de son type (statut et raison, type, objectif, risque, sessions et tripartite en humain, modules IA et type de programme role-play en IA). **`search_clients` (2026-10-26)** liste aussi les programmes de chaque compte en une ligne (statut, type, risque, essentiel du type) et filtre par `program_status`, `program_type` (human / hybrid / ai) et `program_risk` (watch = watch + at_risk) ; les fiches jamais détectées sont nommées dans `programs_not_detected` au lieu de disparaître. Mêmes outils pour les agents (`clientsTools`). **Couverture partielle assumée** : la table ne contient que les deals signés depuis la mise en place de la feature, donc l'absence de fiche ne prouve rien et l'agent bascule sur HubSpot / sheet revenue / Claap / Slack. Quand une fiche manque ou n'est pas enrichie (meetings Claap à confirmer), le résultat porte un `warning` que l'agent relaie à l'utilisateur avec l'action à faire. Les blocs de la fiche v2 sont aussi exposés : `whats_new` (dernier refresh), `insights` (next actions ouvertes, séparées de celles déjà cochées), `checklist` (même calcul que l'onglet To do) et le dernier contact dans `health`. **Fin de contrat (2026-10-09)** : `search_clients` renvoie par compte `contract_end` (date, jours restants, origine `hubspot` / `conversations`, date HubSpot invalide écartée), lue en live comme la vue portefeuille (un appel batch [fetchDealsContractInfo](lib/clients/hubspot-fields.ts)) avec la même règle `resolveContractEnd`, plus le facturé année en cours / all time ("not in revenue sheet", jamais 0), la prochaine facturation et la prochaine action ouverte. Filtre `contract_ends_within_days` pour les renouvellements (trié par fin de contrat, les comptes sans date sont nommés dans `no_contract_end` au lieu de disparaître). `get_client` renvoie toujours `key_dates`, la carte Key dates de la fiche (signature, kickoff, dernier contact, prochaine facturation, fin de contrat). HubSpot injoignable = erreur explicite, jamais "pas de date". `search_deals` lit aussi `contract_end_date`. Avant, aucun outil ne l'exposait et l'agent *Coming Renewals* signalait un outil manquant. **Parité avec la page (audit du 2026-10-09)** : tout ce que la fiche affiche est maintenant lisible par l'agent. Enums traduits comme sur la page ("Installed", "Renewal", pas `installee` / `renouvellement`) ; section `hubspot` = onglet HubSpot cleaner (champs du deal lus en live, valeurs d'enum en libellés, champs vides, suggestions IA marquées comme telles) ; `checklist.hubspot_fields_to_fill` suit l'état live de l'onglet et non plus les suggestions stockées ; `meetings` renvoie aussi les meetings **associés au compte mais non analysés** (`other_matched_meetings`, la timeline Knowledge les affiche : sans eux l'agent voyait 0 meeting sur Plusgrade au lieu de 7) ; `billing_snapshot` = carte Billing (YoY, année précédente, barres par année, RFP) ; `key_dates.contract_start` ; `hubspot_deal_url` ; companies HubSpot rattachées au compte (`account_companies`, avertissement si à confirmer) ; filtre `phase` dans `search_clients` (colonne Phase de la liste). Un seul appel HubSpot par `get_client` ([fetchHubspotDealFields](lib/clients/hubspot-fields.ts), comme le GET de la fiche), lancé en parallèle des lectures Supabase. **Renvoi vers la fiche** : `get_client` renvoie des `page_links` absolus (`NEXT_PUBLIC_APP_URL` ou `URL`) qui pointent sur l'onglet et l'ancre de chaque section (`?tab=knowledge#k-contacts`…), et l'agent termine sa réponse par le lien de la section citée, cliquable aussi dans Slack. La page scrolle sur l'ancre au chargement.

**Couverture Notion** : sur une question de type "comment on fait X / guide-moi", l'agent ouvre **toutes** les pages plausibles du registre en une fois (procédure + écran de l'outil + qui-fait-quoi), pas seulement la première qui matche. Règle §3.0 du cerveau (`AGENT_GUIDE.md`), rappelée dans l'adapter CoachelloHQ ([lib/chat/rag/guide-loader.ts](lib/chat/rag/guide-loader.ts)) et dans la description de `notion_fetch` ; rendue abordable par l'**exécution parallèle des tool calls** d'un même tour ([lib/chat/loop.ts](lib/chat/loop.ts)) : ouvrir 4 pages coûte le temps d'une.

**Revenue (sheet revenue, jamais HubSpot)** : six outils sur le classeur *Dashboard revenue 2026* (téléchargé une fois par minute et partagé entre eux, [lib/billing/revenue-workbook.ts](lib/billing/revenue-workbook.ts)). `get_billing_revenue` (onglet Historique : CA par client et par année, all-time, RFP), `get_revenue_kpis` (agrégés : facturé vs target, renew/new, trimestres, churn, LTV) et `get_invoices` ([lib/chat/tools/invoices.ts](lib/chat/tools/invoices.ts), onglet **Factures**, depuis le 2026-10-02) : facture par facture, sur **n'importe quelle période** (semaine, mois, entre deux dates), filtrable par société, AE / AM / CSM, statut, type, ventilable par semaine / mois / trimestre / société / owner. Les **sommes sont faites en code**, le modèle les recopie. Conventions vérifiées sur le classeur ([lib/billing/invoices.ts](lib/billing/invoices.ts)) : facturé = New + Renew (le total 2026 de l'onglet Factures est exactement le facturé 2026 des KPIs), `Solde SaaS` est une part de `Solde` et ne s'y ajoute pas, et les lignes 2025 sont des totaux annuels datés du 31/12/2025 (pas de granularité infra-annuelle avant 2026). Et depuis le 2026-10-02 aussi ([lib/chat/tools/revenue-plan.ts](lib/chat/tools/revenue-plan.ts)) : `get_client_targets` (objectif vs facturé **par client**, année et trimestres, objectif actualisé, statut YoY Expansion / Contraction / Churned..., en joignant les onglets Clients, Budget vs Actual, Targets et YoY), `get_sales_targets` (objectif vs facturé **par commercial**, onglets Suivi, même parseur que le dashboard AE, objectif actualisé compris : depuis le 2026-10-29 ce parseur lit aussi la colonne *Obj Actualisé* / *Target actu*, `RevenueStream.revisedTarget`, l'ancienne relecture séparée a été supprimée ; **un non-admin ne voit que sa propre ligne**, comme sur le dashboard) et `get_revenue_forecast` (onglet Forecast : prévu vs facturé par trimestre et deals new biz pondérés ; `view='weekly'` : revue weekly des sales du trimestre). Pièges : les targets par client sont des targets **Renew** (leur somme = target Renew société, le facturé des clients sans target est compté à part), le "% Atteinte" du sheet est calculé sur l'objectif **actualisé**, et le détail des deals du Forecast n'est tenu que pour certains trimestres (l'outil le signale et renvoie vers la weekly). L'onglet *Copy flux de treso* (paie, dépenses, trésorerie) n'est **volontairement pas exposé**. L'aiguillage entre les outils vit dans leurs descriptions et dans le pack `finance` du repo `Coachello.RAG`.

**Activité commerciale et flux Slack (2026-10-15, demande de l'agent "Friday Sales Recap" de Gaspard)** : quatre outils pour qu'un agent sorte un récap hebdo avec des chiffres vérifiables.
- `get_sales_activity` ([lib/chat/tools/sales-activity.ts](lib/chat/tools/sales-activity.ts), source agents "HubSpot") lit les **snapshots AE Activity** (`ae_activity_snapshots`) : mêmes chiffres et conventions que `/admin/ae-activity`, rien n'est recalculé (consigne d'Arthur : se baser sur cette donnée, pas sur de nouveaux fetch HubSpot). Par commercial et par semaine / mois / trimestre / semestre / année : appels (sortants, connectés >= 60 s, cold vs sur un deal, issues), emails envoyés, meetings déclarés dans `#1y-new-meetings` **avec le texte de chaque post** (prospect et canal d'acquisition : "Outbound - Coldcall", "incoming lead"…), meetings HubSpot et Claap, leads inbound validés, deals ; option période précédente ; totaux équipe en code (pas de total si un rep manque). **Fraîcheur** : un rep dont le snapshot date d'avant la fin de la période et a plus de 3 h (seuil de `/dashboard`) est recalculé avant lecture (`runAeActivityRefresh({ ownerIds })`, ~1 min par rep, budget 4 min, sinon lecture de l'existant avec `data_as_of` et un avertissement) : le récap du vendredi 17h inclut le vendredi, que le cron de 6h UTC rate. Une métrique en échec dans le snapshot (`dataWarnings`) vaut `null`, jamais 0. Accès : admin = toute l'équipe, non-admin = lui-même (helper partagé [viewer.ts](lib/chat/tools/viewer.ts), même règle que `get_sales_targets`).
- **Canaux Slack clés** ([lib/slack/key-channels.ts](lib/slack/key-channels.ts)) : nom, ID et rôle de `#1a-new-incoming-leads` (`C05S20AHV0D`), `#1y-new-meetings`, `#2x-booking-notifications`, `#new-linkedin-ads-leads`, `#1x-good-news`, `#10/11/12-…`. Injectés dans les descriptions des outils Slack et de la source Slack : le modèle les connaît sans chercher (avant, l'agent devinait des noms et `search_slack` répondait "aucun message" pour un canal inexistant). Tous les outils Slack acceptent un **nom ou un ID** (un ID passe par `conversations.info`, seul moyen de voir un canal privé sans scanner la liste).
- Outils Slack ([lib/chat/tools/slack.ts](lib/chat/tools/slack.ts)) : nouveau `list_slack_channels` (nom, ID, privé, bot membre, description ; canaux clés en tête) ; `get_slack_channel_history` prend `date_from` / `date_to` (jours de Paris, [period.ts](lib/chat/tools/period.ts)), ignore les événements système et lit le contenu des bots dans `attachments` / `blocks` ([lib/slack/message-text.ts](lib/slack/message-text.ts) ; pour un humain `text` fait foi, aperçus de liens écartés) ; `search_slack` nomme les canaux introuvables ou illisibles au lieu de les ignorer.
- `get_inbound_leads` ([lib/chat/tools/slack-feeds.ts](lib/chat/tools/slack-feeds.ts)) : `#1a-new-incoming-leads` lu **en direct** sur la période et croisé par `slack_ts` avec la table `leads` (lecture seule ; la sync de la table n'est déclenchée que depuis Marketing > Leads). **Lead qualifié = validé par l'équipe** ; `awaiting_review` = pending ou pas encore synchronisé, jamais compté comme qualifié ; chaque post est listé (nom, société, origine, owner, deal, tâche d'appel `has_call_task`) avec un extrait sans le téléphone. Depuis le 30/11, un lead validé n'a pas de carte tant que le commercial ne l'a pas créée à la main dans HubSpot (une fois le meeting pris). `get_meeting_announcements` ([lib/chat/tools/meeting-announcements.ts](lib/chat/tools/meeting-announcements.ts)) liste les cartes créées à la main (annoncées par CoachelloHQ dans #1y-new-meetings) et les annonces des commerciaux.
- `get_inbound_leads` renvoie aussi `slack_proposal` : la proposition du bot dans le fil du lead, validée par Quentin en taguant l'owner (voir "Leads : validation dans le fil de #1a").
- `get_coaching_bookings` (même fichier) : `#2x-booking-notifications` (notifications de la plateforme) parsé ligne à ligne. Nouveaux bookings, orientation calls, reports (**un report n'est pas un nouveau booking**), annulations ; **interne = coach tagué "(Internal)"** sur la notification ; répartition par société ; date = notification (réservation), pas la session. Bot token uniquement. **Prérequis** : `@CoachelloAI` doit être invité dans ce canal privé (sinon l'outil renvoie l'erreur avec la commande `/invite`).

**Deals perdus à relancer (2026-10-29, demande de l'agent "Reopen Radar")** : `get_lost_deals_to_reopen` ([lib/chat/tools/lost-deals.ts](lib/chat/tools/lost-deals.ts), source agents "HubSpot") lit les **analyses de perte** (`deal_loss_analyses`, même donnée que la colonne Closed lost de `/deals` en tri Reopen date) : date de relance dans une fenêtre (défaut : mois en cours, Paris ; `include_overdue` pour les relances en retard), pourquoi le deal a été perdu (raisons, explication, cause racine, raison HubSpot), quand et comment relancer (pourquoi cette date, qui, comment, signal à surveiller), tâche HubSpot déjà créée ou non, lien vers la fiche. La date de relance n'est **pas** une propriété HubSpot : sans cet outil un agent la cherchait dans HubSpot et se déclarait bloqué. Accès : deals de l'utilisateur par défaut, un admin peut viser un owner ou toute l'équipe, un non-admin ne voit que les siens. Détail des 50 relances les plus proches (même date : plus gros montant d'abord), `total` donne le nombre exact de la fenêtre. Pour choisir parmi tout un mois : `summary_only` (liste allégée jusqu'à 300 deals : montant, dates, raison, part de responsabilité, pourquoi cette date) puis `deal_ids` (détail des deals retenus, même règle d'accès). Le Reopen Radar s'en sert pour envoyer à chaque AE ses 10 meilleures relances du mois. Seuls les deals déjà analysés y figurent (`analyses_available`).

**Qualification d'un deal** : `get_deal_qualification` ([lib/chat/tools/deal-qualification.ts](lib/chat/tools/deal-qualification.ts), source agents "HubSpot") renvoie ce que la fiche `/deals` affiche (topo en une phrase de l'en-tête, score BANT /100 lettre par lettre, critères à confirmer pour la bande suivante, score en service, Next move, KUNA, buying committee, contacts actifs, récaps Claap), via le même calcul que le brief du chat coach ([lib/deals/coach-brief.ts](lib/deals/coach-brief.ts)).

**Pipeline review (2026-12-03)** : `get_pipeline_review` ([lib/chat/tools/pipeline-review.ts](lib/chat/tools/pipeline-review.ts), source agents "HubSpot", repris par le serveur MCP) renvoie la pipeline review d'un commercial recalculée en direct, par la même fonction que le message Slack ([lib/deals/pipeline-review.ts](lib/deals/pipeline-review.ts)) : résumé par colonne, niveaux de score changés, critère qui manque le plus, deals fragiles en Sales, proches de la colonne suivante, sans contact. La phrase d'action de l'IA n'y est pas (Next move du scoring à la place). Accès : ses deals par défaut, un admin peut viser un owner.

**Couverture meetings Claap ↔ cartes HubSpot (2026-12-04)** : `get_meeting_coverage` ([lib/chat/tools/meeting-coverage.ts](lib/chat/tools/meeting-coverage.ts), sources agents "HubSpot" et "Claap", repris par le serveur MCP) : même lecture que le récap Slack du lundi ([lib/sales-coach/coverage.ts](lib/sales-coach/coverage.ts)) : meetings sans carte (30 j) et décision de la vérification, meetings sur une carte perdue avant le meeting (30 j) avec la carte ouverte de la même société, R1 passés sans meeting Claap sur la carte (7 j), analyses à relancer (7 j). Source illisible signalée dans `errors`. Accès : un non-admin ne voit que ses meetings et les R1 de ses cartes.

**Ce que les calls ont écrit dans HubSpot (2026-12-03)** : `get_call_updates` ([lib/chat/tools/call-updates.ts](lib/chat/tools/call-updates.ts), sources agents "HubSpot" et "Claap", repris par le serveur MCP) : par call, champs remplis avec la valeur d'avant et la phrase du prospect, valeurs gardées car saisies par une personne, note postée ou pourquoi non, prochaine étape convenue. Ne couvre pas les calls d'avant le 03/12 ni les cartes en attente d'un ✅ (`get_pipeline_sync`). Accès : un non-admin ne voit que ses calls.

**Deals perdus récents (2026-12-03)** : `get_closed_lost_deals` ([lib/chat/tools/closed-lost.ts](lib/chat/tools/closed-lost.ts), source agents "HubSpot", repris par le serveur MCP) : mêmes champs que l'alerte #15-closed-lost, sur 30 jours par défaut. Accès : ses deals par défaut, un admin peut viser un owner ou l'équipe.

**Coût de l'IA (2026-12-04)** : `get_ai_usage` ([lib/chat/tools/ai-usage.ts](lib/chat/tools/ai-usage.ts), source agents "AI usage costs", repris par le serveur MCP) : coût estimé des appels Claude d'un mois (`month` = YYYY-MM, UTC) ou des N derniers jours, par feature produit, par appel dans chaque feature et par personne. Mêmes chiffres que `/admin/logs` et le bilan Slack mensuel ([lib/usage/report.ts](lib/usage/report.ts)). Dit ce qu'il ne couvre pas (facture Anthropic réelle, appels hors CoachelloHQ). Accès : un admin voit tout le monde, crons compris ; un non-admin seulement ses appels.

**Meetings d'un compte** (2026-11-30) : `get_account_meetings` ([lib/chat/tools/account-meetings.ts](lib/chat/tools/account-meetings.ts), sources agents "HubSpot" et "Claap", dans le MCP par défaut) renvoie la vue "Meetings on this account" de la fiche deal ([lib/deals/account-meetings.ts](lib/deals/account-meetings.ts)) : par `deal_id`, `company_id` ou `company_name`, tous les meetings Claap analysés du compte (toutes ses cartes) avec type, note de coaching /10, score du deal avant → après, delta, bande, appliqué ou en attente de confirmation, carte et mode de rattachement, résumé ; pour un meeting sans carte, ce qui est parti sur Slack et pourquoi. Dit ce qu'il ne couvre pas (meetings sans Claap, changement de score enregistré depuis le 30/11 seulement). Accès : celui de la page Deals et du Sales Coach (toute l'équipe), comme `get_deal_qualification`.

**Pot d'équipe (2026-10-30)** : `get_team_pot` ([lib/chat/tools/team-pot.ts](lib/chat/tools/team-pot.ts), source agents "Revenue sheet") lit le dernier snapshot du pot (`/pot`) : montant, paliers atteints et la facture qui a franchi chacun, factures depuis le 30/10 avec leur bonus AI, prochain palier, rythme pour 2,7M / 3M, jours restants. Mêmes chiffres que la page et que #office-life. Donnée d'équipe, visible par tout utilisateur connecté (pas de filtre par rep). Ne remplace pas le facturé courant (`get_revenue_kpis`, `get_invoices`) : seules les factures datées à partir du 30/10 y comptent.

**Bascule HubSpot du 30/11 (2026-11-25)** : `get_pipeline_sync` ([lib/chat/tools/pipeline-sync.ts](lib/chat/tools/pipeline-sync.ts), source agents "HubSpot", repris aussi par le serveur MCP) dit ce que CoachelloHQ a écrit dans HubSpot carte par carte (journal `hubspot_write_log` : carte créée en R1 scheduled à la validation d'un lead, passage R1 scheduled > Scoping (SQL) après un R1, score écrit dans `score_medic_kuna`, avec le déclencheur et le résultat), les demandes de confirmation ✅ / ❌ en attente ou répondues (meeting, carte, score proposé), et les réglages de la bascule. L'étape actuelle et le score HubSpot de chaque carte citée sont relus en direct. Ne couvre pas les déplacements faits à la main ni ceux du workflow HubSpot (low / medium / high). Cartes `TEST - ...` exclues sauf `include_tests`. Accès : un admin voit tout, un non-admin ses cartes (owner) et les demandes qui lui sont adressées.

**Plan d'amélioration (2026-11-20), réservé aux Agents** : `get_improvement_plan` ([lib/chat/tools/improvement-plan.ts](lib/chat/tools/improvement-plan.ts), source agents "Improvement plan") lit le classeur Drive "Coachello - improvement plan + ownership.xlsx" (propriétaire Quentin, tenu par Gaspard ; id dans [lib/improvement-plan/config.ts](lib/improvement-plan/config.ts), surchargeable par `IMPROVEMENT_PLAN_DRIVE_FILE_ID`). But : que Gaspard crée des agents de **rappel** (chaque responsable reçoit ses tâches ouvertes, en retard ou à échéance proche ; ou un digest hebdo "Monday Call Reminders").
- **Lecture** ([lib/improvement-plan/plan.ts](lib/improvement-plan/plan.ts)) : un onglet par pôle (Cross team, Legal Security, RH, Finance, Founders, Marketing, Sales, Produit-Dev, To do). Ligne d'en-tête repérée par son contenu (Thème, Axe d'amélioration, Détail / Actions concrètes, Priorité, Responsable, [Details], Échéance, Statut), thème fusionné reporté, "To do" lu en A (tâche) / B (responsable). Une tâche = une ligne, id `<onglet>#<ligne Excel>` ; la cellule Responsable multi-lignes "Prénom : périmètre" (ligne "Un playbook par pôle") est éclatée en une sous-tâche par ligne (`#5.1`, `#5.2`…).
- **Échéances** : date Excel -> jour ; "Fin octobre 2026", "Septembre" -> fin du mois ; "Early September" -> le 10 ; "Q4" -> 31/12 ; "Continuous" / "Continu" -> jamais en retard. Sans année : l'année majoritaire des dates du classeur (2026). En retard = échéance passée et statut différent de "Fait". Statut vide = `unknown`, compté comme ouvert.
- **Responsables** : prénoms résolus en comptes CoachelloHQ (1er mot du nom, sans accents ; à prénom égal, le compte @coachello.io gagne). Groupes : All / Tous = tout le monde, Sales / AE / AM / CSM = rôles des comptes (`is_sales`, `sales_roles`), Founders / Marketing / Product = listes de `PLAN_GROUP_MEMBERS` ([config.ts](lib/improvement-plan/config.ts)), vides tant qu'on ne les a pas remplies (tâches de ces groupes visibles des admins seulement, l'outil dit "members not configured").
- **Accès** (règle commune, [viewer.ts](lib/chat/tools/viewer.ts)) : un admin voit tout le plan et peut filtrer par personne ou groupe (`open_by_owner` = charge par responsable) ; un non-admin ne voit QUE ses tâches (nommé ou via un de ses groupes), quel que soit le filtre demandé. En envoi personnalisé à un groupe, chaque run tourne pour son destinataire : chacun reçoit ses tâches.
- **Pas dans CoachelloAI** (demande d'Arthur) : module dans `AGENT_ONLY_MODULES` de [registry.ts](lib/chat/tools/registry.ts) (handler exécutable, définition absente de `TOOLS`), l'outil refuse tout appel sans `ctx.surface === "agent"` (posé par [lib/agents/run.ts](lib/agents/run.ts)), et les outils Drive génériques refusent ce fichier et le retirent des résultats de recherche (`RESTRICTED_FILE_IDS` de [drive.ts](lib/chat/tools/drive.ts)), y compris dans un agent, sinon un non-admin le lirait en entier.
- **Limites** : lecture seule (impossible de cocher une tâche), cache 5 min, le fichier n'a ni date de création des lignes ni historique (pas de "nouvelles tâches depuis"). Si Quentin convertit le .xlsx en Google Sheet natif, l'id change : mettre à jour `IMPROVEMENT_PLAN_DRIVE_FILE_ID` (la lecture gère déjà les deux formats).

Code : [lib/chat/run-agent.ts](lib/chat/run-agent.ts) (orchestration), [lib/chat/loop.ts](lib/chat/loop.ts) (boucle agentique, tool calls parallèles + filet d'auto-injection Notion), [lib/chat/tools/](lib/chat/tools/) (outils par famille, règles d'usage dans les descriptions), [lib/chat/prompt/build.ts](lib/chat/prompt/build.ts), [lib/notion/](lib/notion/) (client lecture seule). `lib/chat/core.ts` n'est plus qu'un shim de re-export.

Env requises en plus : `NOTION_TOKEN` (intégration interne partagée sur `🧭 DATABASE`), `GITHUB_TOKEN` + `COACHELLO_RAG_REPO` (lecture du repo cerveau privé).

### Agents (`/agents`) : agents récurrents façon Dust (2026-10-02)
N'importe quel membre crée un agent en décrivant en langage naturel ce qu'il veut recevoir et quand ("chaque lundi, mes deals sans activité depuis 14 jours avec une next step"). Un agent = des **consignes** + un **template de message** + des **sources** (familles d'outils de CoachelloAI) + un **planning** + une **destination Slack** (DM de son créateur, canal, ou, pour un admin, le DM de chaque membre d'un groupe).

- **Création** (`/agents/new`) : description, contenu attendu (optionnel), nom (optionnel), planning ("Let AI decide" ou fixé), destination. Le **designer IA** ([lib/agents/design.ts](lib/agents/design.ts), structured outputs, pas de `tool_choice` forcé) produit la spec complète : nom, emoji, couleur, tagline, consignes opérationnelles (seuils explicites), template markdown avec `{{placeholders}}`, sources minimales avec leur raison, planning, langue, et les **hypothèses** qu'il a dû faire (affichées pour vérification). Un **aperçu réel** est calculé dans la foulée (run `preview`, vraies données, rien n'est posté).
- **Validation** (`/agents/[id]`) : l'agent reste en **brouillon** tant que l'utilisateur ne clique pas "Activate". Tout est éditable (consignes, template avec rendu, sources, planning, destination, "Skip when there's nothing new", langue), "Refine with AI" applique une demande de modification en langage naturel puis relance l'aperçu. L'aperçu est rendu **exactement comme Slack** : même conversion `toSlackMrkdwn` que l'envoi réel, puis rendu mrkdwn. Il montre le message du **prochain envoi planifié**, pas celui de maintenant (2026-10-29) : le run `preview` reçoit la date de ce prochain envoi ([run.ts](lib/agents/run.ts), `computeNextRun`) et calcule "ce mois-ci", "cette semaine" par rapport à elle, avec les données disponibles à l'instant. Sans ça, un agent mensuel du 1er prévisualisé le 29 cherchait dans le mois en cours et affichait "Nothing to report" (cas du Reopen Radar). L'en-tête dit quel envoi est simulé ("Preview of the Sun 1 Nov message"). "Run now" garde la date réelle. "Send this to Slack" poste un aperçu déjà calculé sans le recalculer.
- **Exécution** ([lib/agents/run.ts](lib/agents/run.ts)) : la **même boucle agentique que CoachelloAI** ([lib/chat/loop.ts](lib/chat/loop.ts)) avec le même cerveau (socle + guides via `load_guide`), mais seulement les outils des sources cochées ([lib/agents/tools.ts](lib/agents/tools.ts), liste blanche `allowedTools` appliquée dans la boucle). `send_slack_message` est toujours exclu : l'agent ne poste jamais lui-même, la livraison ([lib/agents/slack.ts](lib/agents/slack.ts)) se fait à la seule destination choisie. Identité = l'owner ("mes deals" = ses deals HubSpot, Gmail = sa boîte). Clé Claude de l'owner, sinon clé globale. Le prompt donne la date du dernier envoi pour borner "depuis la dernière fois". Rien à signaler : un message d'une ligne, ou aucun message si "Skip" est activé (run `skipped`). Watchdog à 9 min, heartbeat, étapes d'outils écrites en direct pour l'éditeur.
- **Planification** : **un seul cron** (`agents-dispatch-scheduled`, toutes les 10 min) lance les agents actifs dont `next_run_at` est passé ; aucun cron n'est créé par agent. Le créneau est réservé par un UPDATE conditionnel (jamais deux runs pour le même créneau), un créneau manqué est rattrapé une seule fois. Fréquences : quotidien, jours ouvrés, hebdo (jours au choix), toutes les deux semaines (jours au choix + quinzaine de départ, stockée comme parité de semaine `weekParity` comptée depuis le lundi 1970-01-05 et non en semaine ISO, que les années à 53 semaines décaleraient), mensuel (1 à 28), trimestriel (jour 1 à 28 de janvier, avril, juillet et octobre), au quart d'heure, fuseau au choix (heure d'été gérée, [lib/agents/schedule.ts](lib/agents/schedule.ts)). Pas d'horaire infra-quotidien, volontairement (coût).
- **Outil manquant** ([lib/agents/missing-tools.ts](lib/agents/missing-tools.ts)) : quand l'agent ne peut pas faire exactement ce qui est demandé (aucune source pour la donnée, ex. l'agenda ; une granularité qu'aucun outil ne donne ; une action d'écriture), il ne bricole pas. Au design, le designer liste ces manques (`design_notes.missing_tools`) et construit l'agent pour le reste. En run, le modèle écrit "Not available yet (missing tool)" à l'endroit concerné et pose un marqueur `[[MISSING_TOOL: besoin | raison]]` que le moteur retire, remplace par une ligne "Missing tool: … Ask Arthur to add it to CoachelloHQ." en pied du message Slack, et ajoute à la liste de l'agent. L'éditeur affiche un encart "A tool is missing" (avec "trouvé au design" ou "pendant un run") et un bouton **Ask Arthur to build it** ([app/api/agents/[id]/request-tool](app/api/agents/[id]/request-tool/route.ts)) qui dépose la demande dans la **boîte à idées** (`/admin/ideas`) avec le DM Slack habituel, puis la marque demandée. Badge "Missing tool" sur la carte de l'agent. **Résolution automatique** : à chaque run, l'agent revérifie les manques connus avec ses outils du moment ; un manque qu'il ne resignale pas (un outil a été ajouté depuis) disparaît de la liste. Un run "rien à signaler" ne tranche pas.
- **Historique** (onglet Runs) : chaque run (planifié, manuel, aperçu) avec son message, ses étapes, sa durée, son coût, le lien Slack, et l'erreur en clair (ex. bot pas invité dans le canal : "/invite @CoachelloAI"). Coût moyen par run et estimation mensuelle affichés sur l'agent.
- **Droits** : l'owner et les admins modifient. Un agent qui lit Gmail et poste dans un canal affiche un avertissement.
- **Partage (onglet Team)** ([lib/agents/subscriptions.ts](lib/agents/subscriptions.ts)) : **opt-in**. Un agent est **personnel par défaut** (invisible des collègues, ni lançable ni abonnable par eux, un admin garde l'accès par URL). Son owner l'ouvre à l'équipe avec l'interrupteur **"Share with the team"** (builder, section Sharing de l'éditeur, colonne `agents.shared`) ; un agent partagé apparaît dans l'onglet Team une fois activé. Le repasser en personnel coupe l'accès et les runs des abonnés (avertissement dans l'éditeur). Une copie ("Duplicate") est toujours personnelle. Un collègue peut **"Try it now"** (un essai ponctuel, résultat dans la page, rien n'est envoyé sauf s'il clique "Send to my DMs") ou **"Subscribe"** (le recevoir automatiquement dans son DM à chaque échéance du planning de l'agent). Dans les deux cas l'agent tourne **pour lui** : son identité ("mes deals" = ses deals, sa boîte Gmail, ses comptes), sa clé Claude et son coût, livraison dans **son DM** (même si l'owner poste dans un canal), "depuis la dernière fois" calculé sur **ses** livraisons. La config reste celle de l'owner : ses modifications valent pour les abonnés (contrairement à "Duplicate", qui crée une copie indépendante). Runs cloisonnés (`agent_runs.run_as_user_id`) : l'owner ne voit pas les messages de ses abonnés et réciproquement. Le dispatcher lance un run pour l'owner puis un par abonné ; un agent en pause ne tourne pour personne. Seuls les runs de l'owner tiennent la liste des outils manquants. Cartes : badge "Subscribed", nombre d'abonnés ; les agents auxquels on est abonné apparaissent dans l'onglet **Received**.
- **Envoi à un groupe ("Send to a group")** ([lib/agents/audience-label.ts](lib/agents/audience-label.ts), [lib/agents/fanout.ts](lib/agents/fanout.ts)) : 3e destination, **ouverte à tout utilisateur** (chacun peut créer un agent pour toute l'équipe). Le message porte "from {créateur}" dans Slack. L'audience est **libre** : groupes combinables (Everyone = tous les comptes CoachelloHQ, Sales team = `is_sales` ou un rôle sales, AE, AM, CSM, Admins, lus dans `users.sales_roles` / `is_sales` / `is_admin`), plus des personnes ajoutées ("Also send to") ou exclues ("Except"). Elle est **recalculée à chaque échéance** depuis `users` : un nouvel AM coché dans l'admin reçoit l'agent sans qu'on y touche. L'éditeur affiche la liste des destinataires en direct, avec la même fonction (`matchAudience`) que le dispatcher. Interrupteur **Personalize for each person** :
  - **allumé** : un run par destinataire (`run_as_user_id`, une Background Function chacun), exécuté **pour** cette personne ("my clients" = les siens, sa clé Claude) et livré dans **son** DM. "Skip when there's nothing new" s'applique par personne. Coût × nombre de destinataires (affiché dans le résumé) ;
  - **éteint** : **un seul run** (pour le créateur), message neutre, envoyé en DM à chaque destinataire (résultat par personne dans `agent_runs.deliveries`).
  - Le créateur ne reçoit le message que s'il fait partie de l'audience. Un envoi = un **lot** (`agent_batches`) ; quand plus aucun run du lot ne tourne, le créateur reçoit **une fois** un **récap en DM** (UPDATE conditionnel sur `recap_sent_at`) : une ligne par personne en personnalisé ("Magdalena: 3 clients at risk", "nothing to report", "failed: …", résumé tiré d'un marqueur `[[RECAP: …]]` retiré du message), ou "Sent to 27/28 people" + les échecs nommés en identique. Le dispatcher rattrape les lots dont un run a été tué.
  - **Gmail interdit** (un agent ne lit jamais la boîte d'un collègue) : source grisée dans l'éditeur, retirée à l'enregistrement et filtrée à l'exécution.
  - **Confidentialité (créateur non admin)** ([lib/agents/access.ts](lib/agents/access.ts), `canSeeOthersRuns`) : un run personnalisé tourne avec les **accès du destinataire** (ex. un admin destinataire voit les objectifs de toute l'équipe dans l'outil revenue plan). Seul un créateur **admin** voit donc le contenu des messages des autres. Un créateur non admin voit qui l'a reçu, qui n'avait rien à signaler et les échecs, **pas le contenu** : runs des autres renvoyés sans message ni sources (`redacted`, encart "Only X can see this message"), pas de "Preview as" (403 côté API, aperçu avec ses propres données), pas de ligne `[[RECAP]]` demandée ni stockée (récap "sent"), et les outils manquants trouvés pendant ces runs ne remontent pas sur l'agent. L'envoi identique (un seul run avec les données du créateur) n'est pas concerné.
  - **Aperçu "Preview as"** (admins) : le créateur choisit un membre, l'aperçu tourne pour lui avec ses données, sans rien envoyer. Après le design, l'aperçu tourne pour le premier membre si le créateur n'en fait pas partie. "Send now" (et "Send to the group now" sur un brouillon) déclenche l'envoi groupé après confirmation. L'historique du créateur montre tous les runs du groupe, regroupés par envoi, avec le nom du destinataire (pas ceux des abonnés hors audience, qui restent privés).
  - **Langage naturel** : pour une demande qui vise un groupe ("envoie à tous les AM…", "un message à toute l'équipe…"), le designer propose l'audience (`audience_suggestion` : groupes + personnalisation) et écrit les consignes pour un destinataire ("my" = lui) ou neutres. La proposition s'applique à un brouillon (jamais sur un canal, jamais en silence sur un agent actif en DM), avec un encart "Review the audience" ; les personnes nommées s'ajoutent dans l'UI. Modèles "AM Health Check" (AM, personnalisé) et "Friday Wins" (Everyone, identique), visibles de tous.
  - Un compte sans Slack (ex. un compte de test en @gmail.com) compte dans "Everyone" et échoue à chaque envoi : l'exclure avec "Except" ou supprimer le compte.
- **Onglet Received (côté destinataire, 2026-10-09)** : 3e onglet de `/agents` (entre My agents et Team), tout ce qui arrive dans mes DMs depuis l'agent d'un collègue : les agents dont je suis **membre de l'audience** (`received_via: "group"`, audience recalculée avec `isAudienceMember`, la même règle que le dispatcher, sur les agents actifs ou en pause) et ceux auxquels je suis **abonné** (`received_via: "subscription"`, remplace l'ancienne section "Subscribed" de My agents). Calculé dans `GET /api/agents` à partir de la même requête que Team. **Accès en lecture seule** ([lib/agents/access.ts](lib/agents/access.ts), `loadAgent` → `isRecipient`) : un destinataire ouvre l'agent même s'il n'est pas partagé (avant, le lien Slack, désormais "Open agent", tombait sur un 404), voit sa config et ses messages reçus, peut le dupliquer ; **pas de désinscription**, c'est le créateur qui décide (Except). Envoi personnalisé : ses runs (`run_as_user_id`) et "Try it now". Envoi identique : les runs du créateur qui lui ont été livrés (`deliveries` contient son id avec `ok`, requête `.contains` en JSON stringifié), sans la liste des autres destinataires et avec **son** lien Slack ; pas de "Try it now" (le résultat avec ses données ne serait pas ce qu'il reçoit). **Pas de double DM** : un destinataire ne peut pas s'abonner (400), et le dispatcher ignore les abonnés déjà membres de l'audience.
- **Modèle** : clé `agents` dans /admin > Modèles IA (défaut Sonnet 5.5), pour le designer et les runs. Usage loggué sous `agents` / `agents_design`.

> **À appliquer** : migration [agents.sql](supabase/migrations/agents.sql) (tables `agents`, `agent_runs`). Sans elle la page `/agents` affiche une erreur explicite. Puis [agents_subscriptions.sql](supabase/migrations/agents_subscriptions.sql) (`agent_runs.run_as_user_id`, table `agent_subscriptions`) : sans elle tout fonctionne pour l'owner, mais "Try it now" et "Subscribe" répondent que la mise à jour de la base n'est pas faite. Puis [agents_sharing.sql](supabase/migrations/agents_sharing.sql) (`agents.shared`) : sans elle tous les agents restent personnels et l'onglet Team est vide ; avec elle, les agents existants deviennent personnels (à repartager à la main). Puis [agents_audience.sql](supabase/migrations/agents_audience.sql) (`agent_runs.batch_id`, `recap_line`, `deliveries`, table `agent_batches`) : sans elle, "Send to a group" s'enregistre et l'aperçu fonctionne, mais l'envoi groupé répond que la mise à jour de la base n'est pas faite.

### Serveur MCP (`/api/mcp`) : CoachelloHQ dans Claude, lecture seule (2026-11-25)
Expose les données de CoachelloHQ à un client Claude (Claude Code aujourd'hui, Claude.ai et Desktop après la V1 OAuth) : fiches clients et deals consolidées, revenue, activité commerciale, pour interroger CoachelloHQ sans ouvrir l'app. Plan et décisions : [__documentation/mcp-coachellohq-plan.md](__documentation/mcp-coachellohq-plan.md).
- **Lecture seule, sans CoachelloAI** (décisions du 2026-11-25) : aucune action (le hook `mcp__*` -> allow de Claude Code supprimerait toute confirmation), pas d'outil "demander à CoachelloAI" : le Claude client raisonne lui-même sur les outils bruts.
- **Outils** ([lib/mcp/tools.ts](lib/mcp/tools.ts)) : tous les modules de `MODULES` ([registry.ts](lib/chat/tools/registry.ts)), **moins** les modules génériques (Slack, Gmail, Drive : doublons des connecteurs Claude.ai ; Notion : lu via le connecteur officiel ; web : natif ; LinkedIn : crédits BrightData à chaque appel) et **moins** `WRITE_TOOLS` (outils d'écriture, aujourd'hui `send_slack_message`, set partagé avec les agents). Liste d'exclusion : un nouveau module ajouté en fin de `MODULES` arrive dans le MCP sans rien toucher. 25 outils au 2026-11-25 : HubSpot "à la SalesOS" (pipeline compact, activité fusionnée), `get_deal_qualification` (fiche deal consolidée), `search_clients` / `get_client`, revenue (`get_billing_revenue`, `get_revenue_kpis`, `get_invoices`, `get_*_targets`, `get_revenue_forecast`), `get_sales_activity`, flux Slack calculés, `get_lost_deals_to_reopen`, Claap, `get_team_pot`, `load_guide`. Tous annotés `readOnlyHint`, et `tools/call` refuse tout nom hors de cette liste.
- **Identité et droits** : jeton personnel -> utilisateur CoachelloHQ -> `ToolContext` (`surface: "mcp"`, owner HubSpot, email). Mêmes droits que dans CoachelloAI : la règle `viewer` (un non-admin ne voit que ses objectifs et son activité) reste appliquée dans les outils.
- **Instructions** ([lib/mcp/instructions.ts](lib/mcp/instructions.ts)) : générées au handshake pour l'utilisateur connecté (~8k caractères) : contexte (date, utilisateur, owner_id), équipe HubSpot (`getOwners` de [build.ts](lib/chat/prompt/build.ts)), quel outil pour quoi, conventions de mesure, règle d'accès, procédure Notion, catalogue des guides (`renderCatalog`).
- **Base de connaissance Notion** : notre MCP sert la **carte** (`load_guide("notion_knowledge")`, registre des pages issu de `Coachello.RAG/AGENT_GUIDE.md`), le **connecteur Notion officiel** du client lit les pages (`notion-fetch` par ID, `notion-search` en secours), avec les droits Notion de chacun. En surface MCP, `load_guide` sert une variante du pack (`mcpBody`, préambule `NOTION_KNOWLEDGE_ADAPTER_MCP` de [guide-loader.ts](lib/chat/rag/guide-loader.ts)) : connecteur officiel, lecture seule. ⚠ Le connecteur officiel sait écrire : la lecture seule de la base n'y est qu'une consigne. Plan B si un membre n'a pas le connecteur : retirer `notionTools` des exclusions.
- **Technique** ([lib/mcp/server.ts](lib/mcp/server.ts), [app/api/mcp/route.ts](app/api/mcp/route.ts)) : SDK `@modelcontextprotocol/sdk`, `Server` bas niveau (JSON Schema brut du registre), Streamable HTTP **sans état** en réponses JSON (un serveur par requête, pas de SSE : fonction sync Netlify). Route publique dans `middleware.ts`, auth dans le handler. Timeout de 22 s par outil (sous la limite sync Netlify ~26 s) avec un message "réduis la période" plutôt qu'une 502. Sources des outils (`onSource`) ajoutées en fin de résultat. Instructions calculées seulement pour `initialize`.
- **Jetons** ([lib/mcp/tokens.ts](lib/mcp/tokens.ts), carte "Claude (MCP)" de `/settings`) : `chq_` + 32 octets, seul le hash sha256 est stocké, affiché une seule fois avec la commande `claude mcp add --transport http coachellohq <url>/api/mcp --header "Authorization: Bearer chq_..."`. Expiration 90 jours, 5 jetons actifs max, révocation, `last_used_at` (rafraîchi au plus une fois par heure). Jeton absent ou invalide : 401 ; table absente : 503 qui nomme la migration.

> **À appliquer** : migration [mcp_tokens.sql](supabase/migrations/mcp_tokens.sql) (table `mcp_tokens`). Sans elle, la carte de `/settings` affiche l'erreur qui nomme la migration et `/api/mcp` répond 503 avec le même message.

### Briefing Meetings (`/briefing`)
Prépare automatiquement les meetings à venir en croisant 5 sources :
- **Google Calendar** : 7 prochains jours (max 50 événements)
- **HubSpot** : contacts associés, deals liés, historique (notes, emails, appels, meetings)
- **Gmail** : emails récents avec les participants (30 derniers jours)
- **Slack** : mentions du contact ou de l'entreprise
- **Web (Tavily)** : actualités entreprise / interlocuteur

Synthèse Claude structurée : objectif, identité contact, insights entreprise/interlocuteur, questions à poser, prochaine étape, qualification BANT+. Si un deal est associé, encadré compact avec score IA / stage / montant / raisonnement. Actions : envoi DM Slack, téléchargement .txt, regénération. Cache 4h.

### Deals (`/deals`) - refonte KUNA (2026-10-26), score BANT (2026-11-30)

Inspirée du deck de training "Deal Strategy Coachello" (Drive) : KUNA, buying committee, multithreading, retroplanning. **Règle d'Arthur : le KUNA n'apparaît que dans la fiche d'un deal ouvert**, jamais sur le board ni dans la liste ; le score /100 reste partout (sur le board et la liste, la bande est donnée par la couleur de l'anneau et en infobulle).

- **Board** : kanban du **Sales Pipeline** (`pipeline = default`, ciblé par id : l'ordre des pipelines renvoyé par HubSpot n'est pas garanti) sans Closed Won, avec une dernière colonne **Closed lost** (voir ci-dessous). Étapes lues en live. Les colonnes **vides** et **To nurture** sont repliées en bandeau vertical (clic pour déplier). Carte (refonte du 2026-11-30, briques communes au board, à la liste groupée et à Closed lost dans [board-bits.tsx](app/deals/_components/board-bits.tsx)), sur deux lignes : nom (suffixe HubSpot " - New Deal", " - Renewal" en gris) et montant ; puis **anneau de score** (rempli au prorata, couleur de la bande, chiffre à côté ; bande complète en infobulle, seuils 40 / 60 / 80 de `scoreBand`, [lib/deals/bant.ts](lib/deals/bant.ts)), close date (rouge si dépassée), dernière activité et pastille d'initiale de l'owner (teinte stable par personne, nom en infobulle). En-têtes de colonne à **hauteur fixe** (nom d'étape sur une ligne, complet en infobulle) : les cartes de toutes les colonnes, Closed lost comprise, démarrent sur la même ligne. Le filtre Score propose les mêmes bandes. Clic = la fiche s'ouvre, le board devient une liste groupée à gauche.
- **Header et filtres (2026-11-25)** : switch **Prospection | Sales pipeline** (Sales par défaut), chips de filtre, puis à droite la date du dernier scoring, les KPIs **Pipeline / Weighted / Deals** (hors To nurture, une seule pastille) et les actions (Refresh, Score all pour les admins). **Owner = All owners par défaut** (avant : "My deals", qui donnait un board vide sans explication à qui n'a pas de deal ouvert). Un filtre actif passe son chip en **rose plein** avec sa valeur, et un bandeau **"Filtered view"** sous le header liste les filtres (recherche comprise, chacun supprimable), le nombre de deals qui correspondent (même base que la pastille Deals : "12 of 48 deals match" en vue tous owners) et **Clear all**. La sidebar se **replie à l'ouverture de `/deals`** et reprend son état en quittant la page ([`useAutoCollapseSidebar`](components/sidebar/sidebar-context.tsx)). `/api/deals/list` est **paginé** (pages de 100, plafond 1000) : un appel unique plafonné à 200 aurait tronqué en silence la vue tous owners.
- **Fiche** ([deal-detail-panel.tsx](app/deals/_components/deal-detail-panel.tsx)), de haut en bas (refonte du 2026-11-30) : **en-tête compact** (~80 px, deux lignes : avatar, nom, lien HubSpot, secteur · effectif · owner, boutons **Discuss this deal** et **Rescore** ; pastille score + bande, montant, close date, dernière réponse, âge, stepper réduit à des segments avec l'étape en clair) qui **scrolle avec le contenu** ; dès qu'il passe sous le haut, une **barre collante de 44 px** le remplace (nom, pastille, étape · montant, Discuss, Rescore, fermer), en surimpression pour ne pas faire sauter le contenu ([use-compact-header.ts](app/deals/_components/use-compact-header.ts), même traitement sur la fiche Closed lost). Avant : ~200 px fixes au-dessus de la seule zone qui scrollait. **Topo en une phrase** (2026-12-04) entre les deux lignes de l'en-tête : l'offre en premiers mots (**AI** = coach IA et/ou role-play sans coach humain, **Hybrid** = coaching humain + IA, **Human** = coaching humain seul, plus la population si connue), où en est réellement le deal (dernière étape faite avec le prospect, ce qu'on attend), et facultativement ce qui le décidera ; 30 mots max, dans la langue des échanges. Écrit par le scoring (champ `summary` de la sortie IA, rangé dans `deal_scores.qualification.summary` pour éviter une migration, nettoyé par `sanitizeDealSummary` dans [lib/deal-scoring.ts](lib/deal-scoring.ts)) ; l'offre vient des échanges, à défaut de la propriété HubSpot `type_offre` passée au contexte (AI Roleplay = AI, Human Coaching = Human, les deux = Hybrid). Un deal scoré avant le 04/12 affiche "No summary yet" jusqu'à son prochain rescoring (Rescore, Score all, lot du 1er et du 15, call scoré). Puis la **carte Score (BANT)**, le **Next move**, le **Buying committee** (qui porte le threading : pastille "n/3 active contacts" et liste des contacts actifs), le **Retroplanning**, puis l'existant (timeline, Deep analysis, contacts, LinkedIn, news, activité récente). **Path to close et la carte KUNA ont disparu** : leurs conditions sont des lettres du BANT, et le KUNA complet se déplie dans la carte BANT. L'ancienne colonne "Qualification" (texte) reste écrite en base (`qualification` : digest AE, Slack, Sales Coach).
- **KUNA** ([lib/deals/kuna.ts](lib/deals/kuna.ts)) : 10 dimensions (budget, date de décision, Economic Buyer identifié ET rencontré, force du champion, processus de validation, compétition, trigger d'urgence, contexte orga, population cible, sponsor exec), chacune **K** (confirmé par le prospect, source datée obligatoire), **U** (inconnu), **N** (inconnu bloquant au stage actuel) ou **A** (supposé sans confirmation), avec depuis le 2026-11-30 la **base** de l'hypothèse (`basis`) : `prospect` (dit par le prospect mais partiel ou non validé : "une enveloppe autour de 20k", "on vise novembre") ou `internal` (notre déduction : montant saisi dans le CRM, proposition envoyée par Coachello, enthousiasme lu comme du pouvoir…). Un ancien KUNA sans base est lu `internal` si sa source est vide ou "CRM", `prospect` sinon. C'est la matière du score BANT. Produit par **le même appel IA que le score** (`scoreOneDeal`, Rescore / Score all deals), avec preuve, source et action par dimension, + le buying committee (5 rôles, `talked` / `known` / `unknown`) et la date de go-live si le prospect l'a donnée. Le contexte inclut maintenant les comptes-rendus des meetings Claap analysés et 10 contacts. Un stage avancé sans preuve donne "A" (internal), jamais "K". Le KUNA précédent est fourni au modèle, qui revérifie chaque K au lieu de repartir de zéro. Garde-fou en code : l'EB ne peut pas être "K" si l'EB du committee n'a jamais été rencontré (rétrogradé en A, `prospect` s'il est nommé). Affichage : dans la carte BANT, critère par critère sous chaque lettre, ou tout d'un coup avec "Show all 10 criteria (KUNA)". Deal pas encore re-scoré = carte "Rescore", jamais un tableau vide.
- **Next move** (2026-10-29, [deal-next-move.tsx](app/deals/_components/deal-next-move.tsx)) : bandeau sombre pleine largeur, juste sous la carte BANT. Le scoring renvoie `next_move = { action (14 mots max), by (échéance seulement si fondée), steps (2-3), why }` ([`sanitizeNextMove`](lib/deals/kuna.ts)), stocké dans `deal_scores.next_move`, dans la langue des échanges avec le prospect. `next_action` (texte) reste écrit en version aplatie pour le briefing, le digest AE, les leads marketing et la liste. Un score antérieur n'a que le texte : la fiche l'affiche avec "Rescore for a step-by-step plan".
- **Discussion du deal** ([deal-coach-chat.tsx](app/deals/_components/deal-coach-chat.tsx), refonte 2026-11-25) : **pop-up** ouverte par le bouton **Want to discuss this deal?** du header ou par "Ask how to proceed" sur le bandeau Next move. C'est **CoachelloAI** (mêmes outils, guides du RAG et transport job + polling que `/chat`, donc pas de coupure Netlify) **ciblé sur le deal** : `POST /api/chat` avec `dealId` → `chat_jobs.deal_id` → `runChat` force **Sonnet** et ajoute au system prompt, dans un **bloc à part mis en cache** ([lib/chat/prompt/build.ts](lib/chat/prompt/build.ts)), le brief du deal ([lib/deals/coach-brief.ts](lib/deals/coach-brief.ts) : score en service, score BANT lettre par lettre, Next move, KUNA, committee, threading, 5 derniers récaps Claap) + la méthode KUNA ([kuna-method.ts](lib/deals/kuna-method.ts)) **+ le dossier complet du deal** (`withDossier`) : **transcripts Claap** (table `sales_coach_analyses`, du plus récent au plus ancien, compactés sans horodatage, 60k caractères au maximum, le dernier coupé au milieu s'il dépasse ; les plus anciens sont listés avec leur `recording_id` pour `get_claap_meeting_transcript`), **emails / notes / calls / meetings HubSpot complets** ([`fetchDealExchanges`](lib/deals/context-sources.ts) : historique cité coupé, invitations d'agenda écartées, résumé Claap loggé en double note + meeting dédoublonné ; 40k caractères) et **messages Slack internes** qui citent l'entreprise (10k). Une source illisible est signalée comme telle dans le dossier, jamais confondue avec "rien". Les outils ne servent plus qu'à ce qui manque (transcript ancien, meeting Claap non rattaché, Gmail, Notion, web). ⚠ Taille mesurée sur Helpline le 2026-11-25 : ~58k tokens de dossier, ~87k tokens au premier message (un transcript compte ~2,5 caractères par token) ; les tours suivants relisent le bloc en cache. Ne pas monter les budgets sans remesurer (fenêtre du modèle). Points de cache : tools, socle, bloc deal, dernier message = 4, le maximum de l'API. La conversation vit dans le composant tant que la fiche est ouverte (fermer la pop-up ne la perd pas, une réponse en cours s'affiche à la réouverture ; "New conversation" la remet à zéro), remise à zéro au changement de deal ; bouton Copy sous chaque réponse ; facturée sur la clé Claude de l'utilisateur, comme `/chat`.
- ⚠ **Score de qualification BANT** (décision d'Arthur du 2026-11-30, [lib/deals/bant.ts](lib/deals/bant.ts)) : remplace le score v1 où l'IA notait elle-même 7 dimensions (dont 25 pts d'"Engagement & Momentum", de l'activité qui baisse avec le temps et faisait bouger une carte sans fait nouveau, et des planchers par libellé d'étape). Depuis la bascule, ce score range les cartes dans HubSpot (workflow [PIPE] 01 de Gaëlle) : il doit dire ce qu'on sait, pas l'activité. **L'IA ne note plus, elle classe la preuve** (KUNA + base) **et le code additionne** :
  - **Budget** /25 = budget (25) ; **Authority** /25 = Economic Buyer (10), champion (8), processus de validation (7) ; **Need** /25 = urgence (10), population cible (10), contexte organisationnel (5) ; **Timeline** /25 = date de décision (25).
  - Crédit par critère : **K = 100 %**, **A dit par le prospect = son assurance, de 20 à 80 %** (par pas de 10), **A déduit par nous = 0**, **U / N = 0**. Chaque lettre est arrondie à l'entier et **le total est la somme des 4 lettres affichées** (vérifiable).
  - ⚠ **Assurance d'un "dit par le prospect"** (décision d'Arthur du 2026-11-30, avant : 50 % fixe) : l'IA renvoie `confidence` (20-80) sur chaque A `prospect`, selon le ton (affirmatif ou hésitant, conditionnel), la précision (chiffre, date, nom), qui parle (décideur ou non), la cohérence entre échanges et les conditions posées ; grille dans [kuna-method.ts](lib/deals/kuna-method.ts). 20-30 = évoqué, hésitant ; 40-50 = clair mais vague ; 60-70 = affirmé et précis ; 80 = ferme, corroboré, il ne manque que la confirmation formelle (au-delà c'est un K). L'`evidence` cite les mots du prospect qui justifient le pourcentage. Borné et arrondi en code ([`sanitizeKuna`](lib/deals/kuna.ts)) ; un KUNA d'avant sans `confidence` compte 50 % (aucun score ne bouge sans rescore). Stabilité : le prompt garde l'assurance précédente tant qu'aucun échange nouveau ne porte sur le critère. Affiché "Stated 70%" dans la carte BANT, le récap de call et le brief du chat coach. **100 % = K uniquement**, défini critère par critère dans le prompt : budget = ligne ET montant validés par le prospect ; date de décision ferme ; EB identifié ET rencontré ; champion testé (accès à l'EB obtenu ou décision avancée) ; processus = étapes ET signataire décrits ; urgence = raison liée à une échéance réelle ; population = qui, combien ET objectif ; contexte orga = changement décrit par le prospect (ou absence confirmée), pas lu dans la presse.
  - **Verrou** : pas de 80 (entrée au forecast) si une lettre est sous 13/25, total plafonné à 79. Seuils : moins de 40 Opportunity low, 40-59 medium, 60-79 high, 80+ Qualified opportunity.
  - **Hors score**, affichés : concurrence, sponsor exécutif, threading.
  - L'IA écrit aussi une ligne par lettre (`bant_notes`, langue des échanges), rangée dans `deal_scores.score.components[].note` : explication seulement. Forme stockée inchangée (`{ total, components, reliability }`, 4 composants avec `key` budget / authority / need / timeline), marqueur `score_model = bant` dans `deal_scores` et `deal_score_history`.
  - Sortie IA tronquée ou KUNA incomplet (moins des 8 critères notés) : **pas de score**, le précédent est gardé, rien n'est écrit dans HubSpot, et la fiche affiche "Rescore failed".
  - **Rescore en fond** (2026-11-30, [lib/deals/rescore.ts](lib/deals/rescore.ts)) : le scoring BANT (contexte HubSpot + Claap + Slack, sortie jusqu'à 8 000 tokens) dépasse les ~26 s d'une fonction synchrone Netlify, qui renvoyait sa page HTML de timeout ("Unexpected token '<'" dans la fiche). En prod, `POST /api/deals/score` crée un job (`deal_rescore_jobs`, un seul job en cours par deal), la Background Function `deals-rescore-background` score et persiste, la fiche poll `GET /api/deals/score?jobId=` toutes les 3 s (abandon à 3 min, job "running" de plus de 5 min = perdu). En dev, le résultat revient directement. Migration [deal_rescore_jobs.sql](supabase/migrations/deal_rescore_jobs.sql) appliquée en prod (table vérifiée le 2026-11-30) ; sans la table, la route retombe sur le chemin synchrone d'avant (et la fiche affiche "the server timed out" au lieu de l'erreur JSON).
  - Carte BANT de la fiche : bande sur une échelle 0-100, 4 lettres dépliables (critère, preuve Confirmed / Stated xx% / Assumed / Unknown, points, ce qu'on sait, prochaine action), ligne **"To reach <bande suivante>"** (le plus court chemin en critères à confirmer, gain réel, verrou compris, `nextBandGap`), alertes CRM, date du dernier scoring en haut à droite ("Last scored 12 min ago", "yesterday at 09:10", recalculée chaque minute, "Rescoring…" pendant un rescore), critères hors score sous "Other criteria (not in the score)". Si le score en service diffère du calcul (carte synchronisée qui attend son prochain call, ou ancien score v1), la carte le dit.
  - Mesure du 2026-11-30 ([scripts/bant-backtest.mts](scripts/bant-backtest.mts), lecture seule, sortie markdown pour Gaëlle) : sur les 77 deals ouverts qui ont un KUNA, v1 = 48 low / 21 medium / 5 high / 3 qualified, BANT = 55 / 13 / 5 / 4 ; 21 changent de bande, aucun ne changerait de colonne HubSpot (tous dans le pipeline Sales, que le workflow 01 ne déplace pas). 41 deals ouverts n'ont pas encore de KUNA.
- ⚠ **Threading = contacts actifs, calculé en live** ([`computeThreading`](lib/deals/kuna.ts), utilisé par `/api/deals/details` et le brief du chat coach) : un contact côté prospect est **actif** s'il a **envoyé un email loggé sur le deal** (`hs_email_direction = INCOMING_EMAIL`, parmi les 50 derniers emails) **ou assisté à un meeting Claap** du deal dans les **30 derniers jours** ; adresses @coachello exclues. Les calls HubSpot ne comptent pas (pas d'interlocuteur exploitable). Seuil (règle d'Arthur du 2026-10-29, quel que soit le montant) : **3 contacts = vert**, **2 = threading moyen en orange**, 0-1 = rouge. Affiché dans le buying committee, **hors score** depuis le BANT (il baisse avec le temps, sans fait nouveau).
- **Contexte du scoring** ([lib/deals/context-sources.ts](lib/deals/context-sources.ts), partagé avec l'analyse approfondie, l'analyse de perte et le chat coach) :
  - ⚠ **Engagements HubSpot découpés par 100** : `engagements/batch/read` refuse plus de 100 ids (400, avalé en silence). Avant le correctif du 2026-10-29, un deal de plus de 100 engagements était scoré **sans aucun email ni note** (Helpline : 122). On garde les 100 aperçus les plus récents.
  - **Slack** : messages internes qui citent l'entreprise (nom de la company HubSpot associée, sinon le dealname coupé seulement sur " - " / " | " / " / "), expression exacte, 90 derniers jours, 15 messages, hors canaux de flux auto. Une recherche en échec est signalée comme telle au modèle. Slack n'est jamais compté comme échange avec le prospect ni comme source "K".
  - **Claap** : récaps Sales Coach rattachés au deal **ou à sa company sans deal** (rattachement automatique incomplet), deux enregistrements du même meeting fusionnés.
  - **Rescore après chaque meeting Sales Coach** : une fois le meeting `done`, le deal est rescoré **et sauvegardé**. Un seul appel IA par call depuis le 2026-11-30 (le rescore lancé avant, qui ne voyait pas le meeting et ne servait qu'au récap, a été supprimé) ; ce score est affiché en tête du récap Slack.
- **Retroplanning** : jalons calculés à rebours depuis le go-live (décision J-30, validation interne J-14 avant décision, démo, proposition, qualification, espacés comme l'exemple MODEC du deck). Sans date de go-live : la question du deck à poser au prochain call.
- **Meetings on this account** (2026-11-30, [deal-account-meetings.tsx](app/deals/_components/deal-account-meetings.tsx), sous la timeline) : tous les meetings Claap analysés sur le **compte** (la société primaire de la carte et **toutes ses cartes**, plus les meetings rattachés à la société sans carte), du plus récent au plus ancien : date, titre (lien vers le Sales Coach, résumé au survol), type (Discovery R1, Demo, Health check...), pipeline actuel de la carte (Prospection / Sales pipeline / Customer Success : une même carte naît en Prospection et passe en Sales à 80, l'infobulle de la bande dit si le score déplace encore la carte), "on <autre carte>" si le meeting est sur une autre carte du compte, mode de rattachement, **note de coaching /10**, **score du deal avant → après le meeting avec le delta** et la **bande** obtenue (repère si le meeting a fait changer de bande ; "awaiting confirmation" si le score attend le ✅, "not this deal" si refusé). Une même lib pour l'écran et pour CoachelloAI : [lib/deals/account-meetings.ts](lib/deals/account-meetings.ts) (route `/api/deals/account-meetings?dealId=`). ⚠ Le changement de score par meeting n'est **enregistré que depuis le 30/11** (`sales_coach_analyses.deal_score_change`, écrit par `run-analysis` après le rescore du call : avant, modèle d'avant, après, bande, en attente ou non). Avant : seulement le score après, quand le parcours de la carte l'a écrit dans `deal_score_history` (depuis le 25/11), sinon "-" (jamais 0). Le delta n'est affiché que si avant et après sont tous deux BANT.
- Analyse approfondie (synthèse, risques, dynamique, signaux ; récaps Claap et Slack placés avant les échanges HubSpot car le contexte est coupé à 14k caractères), LinkedIn et news par deal. L'email de suivi et l'envoi Slack de la fiche (`/api/deals/generate-email`, `/api/deals/send-slack`) ont été supprimés le 2026-11-25 : la discussion du deal rédige les relances.

> **À appliquer** : migration [deal_scores_kuna.sql](supabase/migrations/deal_scores_kuna.sql) (`kuna`, `committee`, `go_live_date`). Sans elle le scoring tourne, mais le KUNA n'est pas sauvegardé : la fiche affiche "Rescore", et un Rescore montre le KUNA sans le garder.
>
> **À appliquer** : migration [deals_next_move_reopen_chat.sql](supabase/migrations/deals_next_move_reopen_chat.sql) (`deal_scores.next_move`, `deal_loss_analyses.reopen_date` + `owner_id`, `chat_jobs.deal_id`). Sans elle : la fiche garde le Next move texte, le tri "Reopen date" renvoie une erreur qui nomme la migration, et le chat coach ne peut pas créer sa job. Le chat général n'en dépend pas.

#### Closed lost : colonne + analyse de perte (2026-10-28)

Maquettes et choix d'Arthur : canvas https://claude.ai/artifact/WNHgLLtbCKfW2drkPrm6WX (mélange des structures B et C).

- **Colonne Closed lost** ([deal-lost-column.tsx](app/deals/_components/deal-lost-column.tsx), [/api/deals/lost](app/api/deals/lost/route.ts)) : deals du Sales Pipeline en closed lost, par pages de 30 ("Show older"). ~750 deals perdus au total, d'où la pagination. Hors totaux Pipeline / Weighted. Filtres appliqués : owner, recherche, montant, date de début (pas activité ni score). Deux tris : **Lost date** (`hs_v2_date_entered_closedlost`, le plus récent en haut, lu dans HubSpot) et **Reopen date** (date de relance de l'analyse, la plus proche en haut donc les relances échues d'abord, deals analysés seulement, lu dans `deal_loss_analyses.reopen_date` + filtre `owner_id`, un deal rouvert depuis est écarté). La recherche texte impose le tri Lost date. Carte : raison saisie dans HubSpot (`closed_lost_reason`, "-" = "No reason logged"), ou pastille **Reopen Mar 2027** (orange une fois passée) + cause une fois analysé. Aussi en groupe "Closed lost" dans la liste latérale.
- **Fiche d'un deal perdu** ([deal-lost-panel.tsx](app/deals/_components/deal-lost-panel.tsx)), choisie dès que `/api/deals/details` renvoie `lost` (deeplinks compris). En-tête **100 % HubSpot, sans IA** : montant, date de perte, raison déclarée, **étape d'où le deal est tombé** et jours passés dedans (historique `dealstage`), cycle, **dernière réponse du prospect** (dernier email entrant non @coachello ou meeting Claap non interne), dernier score.
- ⚠ **Pas d'analyse automatique dans l'app** (ni cron, ni Score all) : bouton **Analyze the loss**, puis **Reanalyze**. Moteur [lib/deals/run-loss-analysis.ts](lib/deals/run-loss-analysis.ts) en Background Function `deals-loss-analyze-background`, résultat dans la table `deal_loss_analyses` (séparée de `deal_analyses` pour qu'un deal analysé ouvert puis perdu garde les deux). Contexte : 100 emails entrants/sortants, meetings, calls, notes HubSpot, récaps Claap (deal ou company), Slack (depuis un mois avant la création du deal), dernier scoring + KUNA. Modèle : préférence admin dédiée `deals_loss_analyze`, défaut **Sonnet** (avant le 2026-10-29 : `deals_analyze`, réglée sur Haiku). Log d'usage `deals_loss_analyze`.
- **Analyse en masse sur l'abonnement Claude** ([scripts/loss-analysis-batch.mts](scripts/loss-analysis-batch.mts), 2026-10-29) : tous les closed lost du Sales Pipeline, plus récent d'abord, via `claude -p` (Claude Code headless, abonnement Max) et non l'API. Même contexte, même prompt, même schéma que le bouton (`prepareLossAnalysis` / `finalizeLossAnalysis`). Reprise automatique : un deal déjà analysé au format courant est sauté ; une limite d'usage de l'abonnement arrête le run proprement (code 2), il suffit de relancer. Aucune écriture HubSpot. Lancement : `node --env-file=.env.local --no-warnings --import ./scripts/ts-hooks/register.mjs scripts/loss-analysis-batch.mts [--ids a,b] [--limit N] [--force] [--concurrency 3] [--dry]`, puis `--sync-columns` une fois pour remplir `reopen_date` / `owner_id` des analyses faites avant la migration. ⚠ Le process enfant tourne **sans `ANTHROPIC_API_KEY`** (sinon le CLI facture l'API), sans `--bare` (qui exige une clé), et avec MCP, réglages, skills et outils coupés : sans ça chaque appel embarquait ~178k tokens inutiles. Il partage le quota de l'abonnement avec les sessions Claude Code.
- **Blocs** ([deal-loss-cards.tsx](app/deals/_components/deal-loss-cards.tsx)) : **Loss classification** (raison principale et secondaire dans une **liste fixe de 10** de [lib/deals/loss-analysis.ts](lib/deals/loss-analysis.ts), part contrôlable, étape de la perte, raison déclarée vs suggérée), **How we executed** (6 axes notés 1 à 5 avec preuve), **How the deal went** (phases Momentum / Stall / Silence), **From the symptom to the root cause**, **When and how to reopen**. Pas assez d'échanges = "Not enough data", jamais une raison inventée.
- ⚠ **Un deal perdu vaut toujours une relance** (règle d'Arthur, 2026-10-29) : plus de verdict "worth reopening", l'analyse (`schemaVersion: 2`) donne `reopen = { date, timing, who, how, watchFor }` : date future calée sur le fait qui la justifie (cycle budgétaire, fin probable du contrat concurrent, réorg stabilisée, période donnée par le prospect), qui contacter, comment revenir (canal, angle, AI Role-Play quand la perte venait du prix ou du format), et le signal qui justifierait d'avancer. Une date passée ou invalide est rejetée (`null`, "Reanalyze"), jamais remplacée par une date inventée. Les analyses v1 (verdict yes/maybe/no) affichent "Reanalyze to get the reopening plan".
- ⚠ **Phases : bornes par l'IA, chiffres recomptés en code** (`withPhaseMetrics`) : meetings = jours distincts de meeting HubSpot + Claap, replies = emails entrants du prospect, reply time = médiane du délai entre **notre premier message resté sans réponse** et la réponse (3 relances puis une réponse = délai depuis la 1re relance).
- **Deux écritures HubSpot, au clic uniquement** : **Write to HubSpot** remplace `closed_lost_reason` par la raison suggérée (refusé si le deal n'est pas closed lost) ; **Create a HubSpot task** crée la tâche de relance à la date proposée, assignée à l'owner du deal et associée au deal (une seule par analyse). Les deux sont tracées dans `deal_loss_analyses`.

> Migration [deal_loss_analyses.sql](supabase/migrations/deal_loss_analyses.sql) appliquée le 2026-10-29. Sans elle la colonne s'affiche, mais "Analyze the loss" renvoie une erreur explicite qui nomme la migration.

### Bascule HubSpot du 30/11 : deux pipelines de cartes (2026-11-25)

Gaëlle (CMO) passe HubSpot sur deux pipelines le lundi 30/11 : **Prospection** (`4371889393`, les leads : R1 scheduled, Scoping (SQL), Opportunity low / medium / high, Closed lost) puis **Sales** (`default`, les deals : Qualified opportunity, Proposal, Negotiation, Won / Lost). Son workflow HubSpot `[PIPE] 01` range une carte de Prospection selon `score_medic_kuna` : moins de 40 low, 40-59 medium, 60-79 high, 80 et plus Qualified opportunity du pipeline Sales. Il n'enrôle que les cartes en Scoping ou Opportunity avec `forced_move` faux et `sale_type` renseigné et différent de `rfp`. Scoping est donc une étape de passage : une carte notée en sort aussitôt. Plan complet et questions ouvertes : [__documentation/hubspot-pipeline-switch-plan.md](__documentation/hubspot-pipeline-switch-plan.md).

- **Identifiants, jamais libellés** : pipelines et étapes décrits par ID avec un rôle (r1_scheduled, scoping, opportunity, qualified, won, lost...) dans [lib/hubspot/pipeline-model.ts](lib/hubspot/pipeline-model.ts) ; les libellés ne servent qu'à l'affichage (cache 10 min). `assertPipelineModel()` vérifie le modèle contre HubSpot (`test-switch model`).
- **Un seul point d'écriture automatique** : [lib/hubspot/deal-writes.ts](lib/hubspot/deal-writes.ts) (`createProspectionDeal`, `moveR1ToScoping`, `writeQualificationScore`, `writeTypeOffre`, `writeCallFields`). Règles de Gaëlle : CoachelloHQ ne déplace une carte qu'une fois (R1 scheduled > Scoping), ne clôt jamais, ne touche jamais au lifecycle d'un contact. Chaque écriture relit la carte, vérifie ses garde-fous et ouvre une ligne dans `hubspot_write_log` avant d'écrire : **pas de ligne de journal, pas d'écriture**. Un refus n'est jamais une exception (`{ ok: false, reason }`, libellés anglais dans `REFUSAL_LABELS`).
- **Réglages** ([lib/hubspot/cutover.ts](lib/hubspot/cutover.ts), clé `guide_defaults.hubspot_cutover`, chaque changement daté avec son auteur ; lecture en échec = aucune écriture) : `hubspot_creation` (legacy / contact_task / prospection / frozen ; une valeur inconnue du code en service vaut `frozen`), `meeting_deal_creation` (off / test / on : filet de sécurité de #1y-new-meetings, rappel + proposition quand une annonce n'a pas de carte), `deal_created_post` (off / test / on : message dans #1y pour chaque carte Prospection créée à la main dans HubSpot), `deal_lost_post` (off / test / on : message dans #15-closed-lost pour chaque deal perdu), `contact_lifecycle_write` (legacy / off : `lifecyclestage = lead` dans les 5 flux de création de contacts), `hubspot_r1_move` et `r1_confirm_move` (off / test / on), `hubspot_score_write` (off / test / on_new / on), `type_offre_write`, `scoring_cron` (on / skip), `pipeline_review` (off / test / on : pipeline review des AE en DM, jour ouvré suivant le scoring), `slack_confirm_reaction`, `sales_coach_no_deal_alerts` (test / on : DM aux commerciaux pour un meeting Claap prospect sans carte, cf. Sales Coach), puis ceux des lots suivants (rejet de lead, analyse de perte, réactivation, alertes, Sales Coach v3). **Valeur `test`** : seules les cartes dont le nom commence par `TEST - ` sont écrites. **`on_new`** : cartes créées après l'instant de bascule (posé automatiquement au premier passage de la création sur `contact_task` ou `prospection` à partir du 30/11) ou passées en Scoping par CoachelloHQ ; les cartes migrées gardent leur score dans CoachelloHQ seulement. Décision du 30/11 : toutes les cartes sont rangées par leur score, donc `hubspot_score_write = on` (et non `on_new`) à la bascule, reportée au jeudi 3/12. Une valeur active est refusée avant le 30/11 (sauf `--force`).
- **Lead validé = contact + tâche d'appel (à partir du 30/11, décision du 27/11)** : avec `hubspot_creation = contact_task`, valider un lead **ne crée plus de carte**. [lib/leads/finalize.ts](lib/leads/finalize.ts) (`finalizeLeadContactTask`) trouve ou crée le contact (sans lifecycle) et l'entreprise (même logique que ci-dessous), puis crée une **tâche HubSpot** ([lib/hubspot/task-writes.ts](lib/hubspot/task-writes.ts), journalisée, clé `create_task:lead:<id>` : un nouveau clic renvoie la même tâche) : type CALL, priorité HIGH, sujet `Call <nom> (<société>)`, assignée à l'owner choisi, associée au contact et à l'entreprise, échéance le jour même à 18h (Paris) si la validation a lieu un jour ouvré avant 16h, sinon le jour ouvré suivant à 10h, rappel à l'échéance. HubSpot envoie à l'owner l'email d'assignation. Le corps reprend le lead (extrait, Source, offre, lien Slack) et la consigne : une fois le meeting pris, créer la carte depuis la fiche contact (Prospection › R1 scheduled, avec société, R1 date, owner, Source, Sale type) ; CoachelloHQ l'annonce dans #1y-new-meetings. La carte créée relie le lead et clôt sa tâche d'appel (voir New meetings). Réponse dans le fil du lead : `<@owner> new lead for you: call X (Y). HubSpot: <contact>`. Sur `lead_analyses`, la carte trouvée par l'analyse est effacée (rapprochement flou) et `deal_owner_*` reçoit l'owner choisi (attribution AE Activity) ; sur `leads` : `hubspot_task_id`, `owner_hubspot_id`, `owner_user_id`, `sale_type` (migration `supabase/migrations/lead_call_task.sql`). Un lead revalidé garde sa tâche, ou la voit réassignée si l'owner change. Une carte ouverte déjà associée au contact est signalée dans la fenêtre. Convention de mesure : un lead "avec carte" est désormais un lead dont le meeting a été pris.
- **Création des cartes (Lead Manager, mode `prospection`, secours)** : la fenêtre de validation exige la **Source** (propriété `origin`, 8 valeurs exactes de [lib/leads/origin.ts](lib/leads/origin.ts), "Inbound" par défaut ; la valeur `Partner – inbound lead` contient un tiret demi-cadratin qui doit venir de la constante), l'offre (`type_offre`, case multiple), le **Sale type** (`sale_type` : Direct par défaut, RFP pour un appel d'offres, que le workflow de score ne déplace pas) et le partenaire quand la Source l'exige. L'ancien "Lead source" s'appelle "Marketing channel". Avec `hubspot_creation = prospection`, [lib/leads/finalize.ts](lib/leads/finalize.ts) crée la carte en Prospection / R1 scheduled avec le Sale type choisi et `forced_move = false` (sans eux le workflow 01 ne l'enrôle pas ; Forced move n'est coché que par le Sales, dans HubSpot), contact trouvé par l'email saisi, entreprise du domaine (owner jamais modifié) ; email personnel : l'entreprise portant exactement ce nom si elle est unique, sinon créée avec un avertissement. "Link to this deal" rattache une carte ouverte existante. Réponse dans le fil Slack du lead (`<@owner> new R1 scheduled`). Les faits de la validation (carte, contact, email saisi, Source, offre) sont écrits sur `leads` : une ré-analyse ne les perd plus. En `legacy` (jusqu'au 29/11), le chemin d'avant, sans écraser l'owner d'une entreprise existante.
- **"Create as TEST"** (case de la fenêtre) : en mode `prospection`, une carte ; dans les autres modes, une **tâche d'appel** `TEST - Call ...` sur le contact de test, attribuée à l'admin, et le DM montre le message que l'owner aurait reçu. Carte `TEST - ...` rattachée au contact et à l'entreprise de test A (`salesos-test-a@example.com`, domaine réservé), **attribuée à l'admin qui valide** (jamais au commercial, que HubSpot notifierait), DM de contrôle à l'admin, lead laissé à valider.
- **Après un meeting Claap** ([lib/sales-coach/deal-match.ts](lib/sales-coach/deal-match.ts), [lib/sales-coach/card-flow.ts](lib/sales-coach/card-flow.ts), appelé par `run-analysis` après le score du deal) : rattachement dans l'ordre lien Claap vérifié, **leads** (carte créée ou liée à la validation d'un lead au même email, puis carte Prospection ouverte du contact), **deals** (carte Sales ouverte du contact), puis les méthodes devinées (domaine, nom, IA). **Associer par défaut, ne demander que si on est perdu** (décision d'Arthur du 2026-12-03, remplace la règle stricte du 25/11, [company-match.ts](lib/sales-coach/company-match.ts)) : l'entreprise du call (titre du meeting, domaine email) qui donne son nom à UNE carte ouverte suffit (`company_match`) ; les autres méthodes (email, historique, domaine, nom, date du R1) aussi. La présence est prouvée par Claap **ou par la voix** (quelqu'un d'autre que Coachello parle, `presence_verdict` écrit par run-analysis). **On demande seulement** si : la carte n'est qu'une intuition de l'IA (titre, résumé) ou n'a pas de méthode, plusieurs cartes ouvertes sont possibles à égalité, le compte est déjà client sans que le nom désigne la carte de vente, personne d'externe n'a parlé, ou la carte est en R1 scheduled et le meeting n'est pas un meeting de vente. Mesuré le 03/12 sur 60 jours : 38 calls prospects sur 42 associés sans demander. Sûr : la carte passe en Scoping si elle est en R1 scheduled, puis le score est écrit, et le owner reçoit un DM **seulement si la carte bouge ou change de colonne**. Le DM ne promet un déplacement par HubSpot que si le workflow 01 est allumé ([lib/hubspot/score-workflow.ts](lib/hubspot/score-workflow.ts), état lu en direct). Pas sûr : **demande de confirmation** en DM aux Coachello présents au meeting ("Was this the R1 for ...?" / "Which deal is this meeting about? Maybe ..., but I am not sure at all.", avec le meeting, la carte et la raison du doute), réponse par **réaction ✅ / ❌** sur le message, ✅ / ❌ dans son fil, ou bouton "Confirm this card" de la fiche Sales Coach (qui nomme la carte et le meeting). **Rien n'est écrit sur le deal avant la confirmation, ni dans HubSpot ni dans CoachelloHQ** (décision d'Arthur du 25/11) : le score calculé au meeting attend dans la demande (`proposed.scoreResult`) et n'est rangé qu'au ✅, sauf si le deal a été rescoré depuis (le calcul le plus récent prime) ; au ❌ il n'y a rien à défaire. Un meeting en attente ou refusé ne nourrit pas le deal ([fetchSalesCoachRecaps](lib/deals/context-sources.ts) l'écarte du score, du KUNA, du coach et de l'analyse de perte). Tant qu'aucune demande ne peut être posée (réglage en test sur une vraie carte, personne à qui la poser), le score est rangé comme avant. Une demande par meeting : une ré-analyse remplace la précédente. Une demande expire au bout de 7 jours, se ferme si le deal du meeting change, et une demande émise en mode test n'écrit rien sur une vraie carte. Méthode enregistrée sur l'analyse (`deal_match_method`, `stage_move_result`). Un meeting de test (`rec_test_...`) ne touche que les cartes TEST, un vrai meeting jamais.
- **Champs du deal et note après chaque call** (décisions d'Arthur du 2026-12-03, [lib/sales-coach/call-publish.ts](lib/sales-coach/call-publish.ts)) :
  - **Lecture** : pendant l'analyse, un appel IA de plus ([call-facts.ts](lib/sales-coach/call-facts.ts), clé de modèle `call_facts`, Sonnet 5.5 par défaut) relève ce que le prospect a dit, avec sa phrase. Le code ([call-facts-check.ts](lib/sales-coach/call-facts-check.ts)) n'accepte que si la phrase est **mot pour mot** dans la transcription, dite par un **externe nommé** (jamais un Coachello, jamais "Speaker 1"), et si la valeur est dans la liste HubSpot ou le nombre dans la phrase ; une seconde lecture IA, sans la transcription, rejette les phrases hors sujet. Rangé dans `sales_coach_analyses.call_facts` (faits refusés compris, avec la raison).
  - **Champs possibles** ([call-fields.ts](lib/hubspot/call-fields.ts)) : `budget_confirmed`, `estimated_budget`, `authority`, `champion`, `need`, `timeline` (tranche calculée en code depuis la date donnée), `needs`, `target_population`, `estimated_number_of_coachees`, `required_languages`, `tools_they_use`, `geographic_scope`, `hs_next_step`. **Jamais** : Amount, Close Date, étape, owner, perte, contrat, facturation, lifecycle.
  - **Une saisie humaine n'est jamais remplacée** (`decideField`) : CoachelloHQ ne met à jour que ses propres valeurs, reconnues par `hubspot_write_log`. Un champ vidé par quelqu'un reste vide. "-", "/", "n/a" comptent comme vides. Seule exception : un Next step saisi **avant** le call est remplacé. Un call plus ancien n'écrase pas un plus récent.
  - **Quand** : call de vente, carte ouverte Prospection ou Sales, rattachement sûr ou confirmé (✅). Rien n'est écrit avant. Le récap Slack gagne une ligne "HubSpot updated: ...".
  - **Note** ([note-writes.ts](lib/hubspot/note-writes.ts)) : une par call et par carte, dans les activités du deal, à la date du call, **sans owner**. Titres en anglais, contenu dans la langue du call : Where it stands, What changed in this call, Still missing, Next step, Fields updated (avec la phrase du prospect), To check (Close Date passée, Amount différent, saisie humaine gardée). Ré-analyse : la même note est mise à jour. Note supprimée par quelqu'un : jamais recréée.
  - **Calls clients** : note seulement, si un externe était là (Claap ou voix) et que l'entreprise du call est celle de la carte ; sur la carte reliée si c'est une carte client ouverte, sinon sur la seule possible (`evaluateClientCard`).
  - **Call déplacé vers une autre carte** (Change deal) : la note est retirée de l'ancienne carte et ses champs reprennent leur valeur d'avant, sauf s'ils ont changé depuis.
  - ⚠ **Nos notes ne sont pas des échanges** : `isSalesOsNote` ([salesos-notes.ts](lib/hubspot/salesos-notes.ts)) les écarte du score, de l'analyse du call, de l'analyse du deal, de l'analyse de perte, du chat coach et de la Watch List, et elles ne comptent pas comme activité nouvelle dans le lot bimensuel. Tout nouveau lecteur de notes HubSpot doit faire pareil.
  - **Réglages** : `call_note_write` et `call_fields_write` (off / test / on, `test` par défaut = cartes TEST). Migration [call_publish.sql](supabase/migrations/call_publish.sql) : sans elle rien n'est publié. Les calls d'avant ne sont pas repris. Banc : [scripts/test-call-publish.mts](scripts/test-call-publish.mts) (`check` hors ligne, `dry --limit 20` relit les derniers calls sans rien écrire sur les deals, `live --deal ID` sur une carte TEST).
- **Un seul score, écrit à chaque rescoring** (décision d'Arthur du 2026-11-30) : le score affiché dans CoachelloHQ (`deal_scores.score`, BANT depuis le 2026-11-30) est celui écrit dans HubSpot (`score_medic_kuna`), et **tout rescoring l'écrit**, pas seulement un call : le call scoré par [lib/sales-coach/card-flow.ts](lib/sales-coach/card-flow.ts) (avec sa confirmation quand le meeting est incertain), le Rescore de la fiche, "Score all" et le lot bimensuel par [lib/deals/score-sync.ts](lib/deals/score-sync.ts) (`persistAndSyncDealScore` : score rangé, puis `writeQualificationScore`, puis `deal_score_history`). Mêmes garde-fous que le call : réglage `hubspot_score_write`, carte ouverte de Prospection ou Sales, jamais en R1 scheduled, rien si la valeur est inchangée. Le workflow [PIPE] 01 range ensuite la carte (ses filtres incluent les `forced_move` et `sale_type` vides depuis le 26/11). Après un Rescore, la fiche dit si le score a été écrit dans HubSpot ou pourquoi non. Tant que le réglage est sur `test`, le score change dans CoachelloHQ mais pas dans HubSpot (aucune vraie carte ne bouge).
- **Protections livrées avant le 30/11** : webhook HubSpot trié par ID d'étape avant tout appel (seules les entrées en `closedwon` ou "Renouvelé" sont lues : la migration de 209 deals ne le noie pas) ; `/deals` à deux boards (Prospection | Sales pipeline), cartes TEST visibles des seuls admins ; colonnes et pertes lues par ID dans AE Activity, le funnel leads, la Watch List, le Sales Coach (prospect ou client) et `get_deals` ; `scoring_cron = skip` suspend le scoring du 1er décembre.
- **Slack** : la route [app/api/slack/events/route.ts](app/api/slack/events/route.ts) traite `reaction_added` (scope `reactions:read`, événement abonné le 2026-11-25) et les réponses dans le fil d'une demande, avant CoachelloAI ; la demande passe de `pending` à `received` par une mise à jour conditionnelle avant [netlify/functions/slack-confirm-background.mts](netlify/functions/slack-confirm-background.mts) (une seule exécution).
- **Banc de test** : [scripts/test-switch.mts](scripts/test-switch.mts) (`node --env-file=.env.local --no-warnings --import ./scripts/ts-hooks/register.mjs scripts/test-switch.mts <commande>`) : `status`, `model`, `log`, `create --card a|b`, `move`, `score`, `meeting --card a|b [--deal ID] [--unsure] [--score N]` (rejoue le parcours réel d'un meeting analysé), `confirm --deal ID` (lit la réaction ✅ / ❌ posée sur le DM et la traite comme l'app déployée), `refuse --deal ID` (une vraie carte doit être refusée), `cleanup [--archive]`, `set KEY VALUE`, `cutover-at`.
- **Migration** : [supabase/migrations/hubspot_pipeline_switch.sql](supabase/migrations/hubspot_pipeline_switch.sql) (appliquée le 2026-11-25) : `hubspot_write_log`, `slack_confirmations`, `deal_score_history`, `deal_alert_log`, colonnes de validation sur `leads`, suivi du rattachement sur `sales_coach_analyses`, synchro HubSpot sur `deal_scores`, file d'analyse de perte sur `deal_loss_analyses`.
- **Lundi 30, dans l'ordre** : `hubspot_creation = contact_task` (ou `frozen`), `contact_lifecycle_write = off`, `scoring_cron = skip` avant que Gaëlle commence ; elle migre et renomme ; `test-switch model` ; puis `hubspot_r1_move`, `r1_confirm_move` et `hubspot_score_write = on_new` si leurs tests sont passés. Cartes créées à la main : migration `hubspot_deal_posts.sql`, souscription **Deal · Created** ajoutée aux webhooks de l'app privée HubSpot (même URL), `deal_created_post = test`, test avec Gaëlle dans le DM d'Arthur, puis `deal_created_post = on` et `meeting_deal_creation = on`.

### New meetings : cartes créées à la main dans HubSpot, annoncées dans #1y-new-meetings (2026-11-30)

Décision d'Arthur du 30/11 (remplace celle du 27/11, "la seule création de carte passe par #1y") : **le commercial crée la carte lui-même dans HubSpot** (Prospection › R1 scheduled), avec les champs rendus obligatoires : contact, société, R1 date (`r1_date`), owner, Source (`origin`), Sale type (`sale_type`) ; `booked_by` est aussi exigé par Gaëlle. HubSpot ne sait pas rendre le contact ni la société obligatoires à la création d'un deal (seulement des propriétés) : le message Slack les signale. CoachelloHQ annonce chaque nouvelle carte dans #1y-new-meetings (`C05H8P0CK43`) ; le flux des annonces reste en filet de sécurité, presque toujours silencieux. La validation d'un lead ne crée que le contact et une tâche d'appel (voir la bascule ci-dessus).

- **Webhook "nouvelle carte"** : souscription `deal.creation` de l'app privée HubSpot, sur la route existante [app/api/webhooks/hubspot-closed-won/route.ts](app/api/webhooks/hubspot-closed-won/route.ts) (même signature v3). La route ne lit pas HubSpot (5 s pour répondre) : une ligne `pending` par carte dans `hubspot_deal_posts` (clé = ID du deal, un rejeu n'ajoute rien), puis un appel à la fonction de fond `deal-created-background`. Réglage `deal_created_post` à `off` ou illisible = rien.
- **Traitement** ([lib/meetings/new-cards/](lib/meetings/new-cards/)) : attente de 25 s (associations et champs saisis juste après l'événement), bail par ligne, lecture groupée (propriétés, contacts, société primaire, annuaire des owners par owner ID **et user ID** : `hs_created_by_user_id` est un user). Pas de message pour : carte supprimée, pipeline autre que Prospection, carte créée par CoachelloHQ (`create_deal` dans `hubspot_write_log`, le fil #1y l'a déjà dit), carte sans `hs_created_by_user_id` ou importée (workflow, intégration, import). **Coupe-circuit** : plus de 8 cartes éligibles d'un coup = rien dans #1y, une alerte dans le DM d'Arthur (migration, import). Carte `TEST...`, `TEST2...` ou `DEMO...` = toujours le DM d'Arthur. Échec : 3 essais, relance par le balayage de `meeting-announcements-scheduled`.
- **Message** (anglais) : `:calendar: *New meeting and card created* by <créateur>: <carte> (Prospection › <étape>)`, puis Contact (nom, poste, email, "+N more"), Company, Meeting date (R1 date à l'heure de Paris, date seule si 00:00), Owner, Booked by (seulement s'il diffère du créateur), Source, Sale type. Champ vide : `:warning: Missing in HubSpot: company, meeting date. @créateur please complete the card.` (seul cas de mention ; la R1 date n'est réclamée que pour une carte créée en R1 scheduled, comme le veut la propriété `r1_date`). Mode test : `:test_tube: Test · would be posted in #1y-new-meetings`.
- **Boucle fermée** (vraie carte) : une annonce #1y en attente du même contact (email) ou de la même société, des 30 derniers jours (`proposed`, `awaiting_info`, `failed`, `existing_card`), passe à `linked` (`deal_link_origin = hubspot`) et le message du bot devient `:white_check_mark: Card created in HubSpot by X: <carte>.` (une carte TEST ne clôt que des annonces de test) ; le lead inbound validé du contact, encore sans carte, est relié ([lib/leads/link-deal.ts](lib/leads/link-deal.ts), en `test` comme en `on`) ; **en `on` seulement** : sa tâche d'appel est associée à la carte puis close (journal, déclencheur `hubspot_deal_created`) et les enregistrements Claap déjà là sont rattachés ([lib/sales-coach/attach-deal.ts](lib/sales-coach/attach-deal.ts)).
- **#1y en filet de sécurité** ([lib/meetings/decision.ts](lib/meetings/decision.ts), fonction pure `replyDecision`) : le bot **se tait** pour le bavardage, un meeting partenaire, client ou non commercial (ce que dit l'annonce), un doublon (même contact ou société annoncés dans les 30 jours), une carte ouverte trouvée avec une identification nette (carte du contact = statut `linked`, lien sûr pour le Sales Coach ; carte de la société seulement = `existing_card`). Il **répond** seulement : (1) meeting prospect sans carte ouverte : `:wave: No card in HubSpot yet for this meeting. Create the card in HubSpot (Prospection › R1 scheduled), or react ✅ and I'll create it:` + contact, société, date, owner, Source, Sale type (s'il manque un champ : "reply here with ... and I'll create it") ; (2) carte trouvée par une identification incertaine (lead retrouvé par le nom seul ou la société seule, contact trouvé par son poste, homonymes, société au nom approchant, champ `uncertain` de la proposition) : `:thinking_face: Is this meeting for the open card X (owner Y)? React ✅ if it is. New opportunity? Create the card in HubSpot (Prospection › R1 scheduled), or reply "new card".` (✅ ou "yes" = `linked`). Vérification HubSpot en échec = rappel + proposition avec une ligne "I couldn't fully check HubSpot". Un prospect dans une société déjà cliente (autre filiale) n'est pas rendu silencieux (Source proposée : Existing Customer).
- **Lecture de l'annonce** ([lib/meetings/extract.ts](lib/meetings/extract.ts)) : IA à sortie structurée (`output_config.format`, préférence de modèle `meetings`, Sonnet 5.5 par défaut), avec les captures jointes (jusqu'à 3) et les messages transférés. Dates relatives résolues depuis la date du post (fuseau Paris). La Source est une clé traduite **en code** vers les valeurs exactes de [lib/leads/origin.ts](lib/leads/origin.ts).
- **Email du prospect** ([lib/meetings/enrich.ts](lib/meetings/enrich.ts)), dans cet ordre : lead validé (inbound, par email ou nom + société, 120 jours), puis contact HubSpot (par email, par nom, ou par poste dans la société), sinon le bot le **demande dans le fil** et refuse de créer tant qu'il manque. Un admin peut écrire "create without email". Carte ouverte cherchée sur le contact d'abord, puis sur la société.
- **Le fil** ([lib/meetings/thread.ts](lib/meetings/thread.ts)) : seulement quand le bot a répondu. Chaque message d'une personne autorisée (auteur, owner proposé, admins) est lu par l'IA ("her email is …", "it's an RFP", "moved to 12/12", "new card") et le message du bot est mis à jour. Une réponse qui complète ce qui manquait crée la carte tout de suite (un message qui n'est qu'un email passe sans IA) ; une simple correction attend le ✅. Le fil d'une annonce où le bot s'est tu est ignoré (conversation entre collègues). Une modification de l'annonce met le message du bot à jour sur place ; une annonce silencieuse est relue et le bot ne parle que si la décision devient "pas de carte" ou "doute".
- **Au ✅ (mode on)** : contact(s) trouvé(s) ou créé(s) sans lifecycle, société, carte Prospection / R1 scheduled par `createProspectionDeal` (déclencheur `meeting_announcement`, clé `create_deal:announcement:<id>`) avec **`r1_date`** (date et heure du meeting, minuit à Paris sans heure) et **`booked_by`** (owner de l'auteur de l'annonce, seulement si c'est une option de la propriété), la date du meeting étant obligatoire ; lead relié, tâche d'appel close, enregistrements Claap rattachés, owner mentionné dans le fil.
- **Branchement Sales Coach** : méthode `meeting_announcement` dans [lib/sales-coach/deal-match.ts](lib/sales-coach/deal-match.ts) (annonce `created` ou `linked`, email parmi les participants, meeting à ±14 jours) ; une annonce silencieuse sur la carte du contact compte (statut `linked`), pas celle sur la carte de la société.
- **Rappel et expiration** ([lib/meetings/maintenance.ts](lib/meetings/maintenance.ts), toutes les 15 min) : avant le rappel à 24 h, le bot revérifie qu'aucune carte n'a été créée entre-temps (si oui : proposition close sans rappel, 3 vérifications par passage) ; sinon DM `Reminder: still no card in HubSpot for the meeting with X. Create the card in HubSpot (Prospection › R1 scheduled), or react ✅ on my message`. Expiration au plus tard de (annonce + 14 j, meeting + 2 j).
- **Réception Slack** : [lib/meetings/ingest.ts](lib/meetings/ingest.ts) depuis la route des événements, avant l'abandon des rejeux ; enregistrement idempotent, traitement dans `meeting-announcement-background` sous bail exclusif. Les mentions du bot dans #1y ne déclenchent jamais CoachelloAI. Événements Slack requis : `message.channels`, `message.im`, `reaction_added`.
- **Modes** : `deal_created_post` (off / test / on) pour le message des cartes créées à la main, `meeting_deal_creation` (off / test / on) pour le filet de sécurité. **Test = tout dans le DM d'Arthur** : aperçu des vraies cartes, annonces "new meeting ..." écrites au bot ou transférées, vraies annonces de #1y recopiées ; chaque décision silencieuse sur une annonce y donne une ligne (`:test_tube: Test · ...: the bot stays silent (open card X).`). Le ✅ crée une carte `TEST - ` sur le contact de test.
- **Données** : `hubspot_deal_posts` (une ligne par carte reçue : statut, raison d'un non-envoi, champs lus, champs manquants, message posté, annonce close, lead relié, tâche close), migration [supabase/migrations/hubspot_deal_posts.sql](supabase/migrations/hubspot_deal_posts.sql) ; `meeting_announcements` et `meeting_announcement_events`, migration [supabase/migrations/meeting_announcements.sql](supabase/migrations/meeting_announcements.sql).
- **CoachelloAI / Agents** : `get_meeting_announcements` ([lib/chat/tools/meeting-announcements.ts](lib/chat/tools/meeting-announcements.ts), sources agents "Slack" et "HubSpot") : `hubspot_cards` (cartes créées à la main : créateur, champs, manques, posté ou non et pourquoi, annonce close, lead relié, tâche close) et `announcements` (statut, champs et provenance, carte). Un non-admin ne voit que ses annonces et les cartes qu'il a créées ou dont il est l'owner. Tests exclus sauf `include_tests`.
- **Bancs de test** (lecture seule) : [scripts/test-deal-post.mts](scripts/test-deal-post.mts) `recent [--limit 10]` ou `<dealId> [--mode test] [--post]` (décision et message pour une carte ; `--post` l'envoie dans le DM d'Arthur) ; [scripts/test-meeting-announcement.mts](scripts/test-meeting-announcement.mts) `replay --days 30` (décision du bot pour chaque vraie annonce : silence et pourquoi, rappel, question) et `simulate --text "…"`.

### Leads : validation dans le fil de #1a-new-incoming-leads (2026-11-30)

Décision d'Arthur du 30/11 : même mécanique que #1y, appliquée aux leads. Pour chaque **vraie demande** postée dans #1a (`C05S20AHV0D`, canal privé), le bot répond dans le fil en **taguant Quentin** avec une proposition courte ; **Quentin seul** valide, en taguant l'owner dans le fil : contact + tâche d'appel HubSpot assignés à cet owner, par le même chemin que le modal du Lead Manager (`finalizeLeadContactTask`, voir la bascule ci-dessus). Le modal reste disponible (secours si Quentin est absent) et les deux restent synchronisés. Code : [lib/leads/slack-flow/](lib/leads/slack-flow/).

- **Tri sans IA** ([classify.ts](lib/leads/slack-flow/classify.ts)) : formulaire du site (`*champ*: valeur`) avec un nom ou un message (Talk-to-expert, Teams app) = proposition ; formulaire avec un email seul (Case study email form, AI bot gate form, Resource Brochure form) = **aucune proposition** (statut `skipped`, `email_gate`), il reste dans le Lead Manager ; texte libre d'un collègue = proposition seulement si l'analyse y trouve un email, un nom ou une société (sinon `not_a_lead`). Lead déjà validé ou rejeté dans le Lead Manager = `already_handled`.
- **Proposition** (anglais, 4 lignes, [proposal.ts](lib/leads/slack-flow/proposal.ts)) : `<@Quentin> :inbox_tray: *New lead: create the contact and a call task?*`, puis contact · email · société (· `in HubSpot (owner X)` si le contact existe), puis `Source: Inbound (canal marketing) · Offer: ... · Sale type: Direct`, lignes conditionnelles (carte ouverte, info manquante), et `Tag the owner here to validate and assign it to them. ❌ to reject. Something wrong? Reply here.` Source = propriété HubSpot `origin`, `Inbound` par défaut ; l'offre vient de l'analyse IA du lead, qui extrait désormais `offer_types` (AI Roleplay / Human Coaching, d'après les mots du prospect, aussi pré-cochée dans le modal).
- **Le fil** ([process.ts](lib/leads/slack-flow/process.ts)) : seuls les messages de Quentin comptent (les autres sont journalisés). Un tag seul d'un collègue qui a un owner HubSpot = validation directe, sans IA. Un email seul = corrigé sans IA. Le reste passe par l'IA ([thread.ts](lib/leads/slack-flow/thread.ts), même modèle que #1y) : corrections (Source, partenaire, offre, Sale type, email, nom, société), rejet ("spam", "coach qui postule"), question. Tag alors qu'il manque une info (email, société, partenaire exigé par la Source) : `awaiting_info`, l'owner est retenu, et la réponse qui comble crée aussitôt. Plusieurs owners tagués, ou une personne sans owner HubSpot : réponse courte, rien n'est écrit. ❌ ou "reject" = lead `rejected` (comme Reject dans le Lead Manager). Un nouveau tag après validation **réassigne** la tâche (`revalidateTaskLead`).
- **Après validation** : la proposition est remplacée par `✅ Contact + call task created by @Quentin · X (Y) · Owner: Z · due ... · HubSpot contact`, et `finalizeLeadContactTask` poste la réponse qui tague l'owner (`new lead for you: call X`), seule à le notifier. Validation ou rejet depuis le Lead Manager : la proposition devient `Validated in CoachelloHQ by ...` / `Rejected in CoachelloHQ by ...` ([web.ts](lib/leads/slack-flow/web.ts)).
- **Validateur** : `LEAD_VALIDATOR_EMAIL` (défaut `quentin@coachello.io`), retrouvé dans `users` (Slack id, owner HubSpot). Aucun autre admin ne valide dans le fil.
- **Réglage** `lead_slack_validation` (off / test / on, défaut off, [lib/hubspot/cutover.ts](lib/hubspot/cutover.ts)), modifié par `scripts/test-switch.mts set lead_slack_validation test`. **Test** : chaque nouveau lead est recopié dans le DM d'Arthur (seul à pouvoir taguer), la tâche est une tâche `TEST - ` sur le contact de test, rien n'est écrit sur le lead. **On** : proposition dans le fil de #1a.
- **Réception** ([ingest.ts](lib/leads/slack-flow/ingest.ts)) : route des événements, juste après #1y, avant l'abandon des rejeux ; enregistrement idempotent (clé du post ; `msg:<canal>:<ts>` pour un message du fil, `event_id` pour une réaction), traitement dans `lead-proposal-background` sous bail exclusif. La ligne `leads` est créée par le traitement de fond si la sync ne l'a pas déjà faite (sync extraite dans [lib/leads/sync.ts](lib/leads/sync.ts)), puis l'analyse IA du lead tourne (reprise si le modal l'a déjà faite). **Événement Slack requis : `message.groups`** (#1a est privé ; scope `groups:history`), en plus de `reaction_added` : en place dans l'app Slack.
- **Maintenance** ([maintenance.ts](lib/leads/slack-flow/maintenance.ts), `lead-proposals-scheduled` toutes les 15 min, rien si le réglage est à off) : relance des analyses bloquées (abandon après 3 essais), des événements perdus, **rattrapage** des posts de #1a manqués (sync, puis proposition pour les leads postés depuis l'allumage du réglage, fenêtre de 24 h, jamais l'historique), **lecture de secours** des fils ouverts (même clé que l'événement : un message n'est jamais traité deux fois ; sans `message.groups`, le flux marche donc avec 15 min de délai), un **rappel en DM à Quentin** 24 h après une proposition restée sans owner (heures ouvrées Paris, une fois). Pas d'expiration.
- **Digest des leads orphelins** : un lead validé avec sa tâche d'appel (ou relié à une carte) n'est plus signalé comme orphelin.
- **Données** : `lead_slack_proposals` (une ligne par post : mode, statut, raison du skip, fil, message du bot, proposition, corrections, journal du fil, owner retenu, owner, tâche, contact, décision) et `lead_slack_events` (file des réactions et messages du fil), migration [supabase/migrations/lead_slack_proposals.sql](supabase/migrations/lead_slack_proposals.sql), appliquée le 2026-11-30.
- **CoachelloAI / Agents** : `get_inbound_leads` (source "Slack") renvoie `slack_proposal` par lead (statut, raison du skip, owner, décidé par, dans Slack ou CoachelloHQ) ; mode réel seulement.
- **Banc de test** [scripts/test-lead-proposal.mts](scripts/test-lead-proposal.mts) : `replay --days 45` (lecture seule : tri de chaque post de #1a et message que le bot posterait, depuis l'analyse en base), `simulate --text "…"` (tri d'un texte), `mirror --ts <slack_ts>` (écrit : proposition de TEST pour un lead existant, traitée sur place, dans le DM d'Arthur ; réglage à `test`).

### Prospecting (`/prospecting`) - refonte v2 (2026-10-02)

Une seule app façon lemlist, qui remplace les anciennes pages Prospection (single) et Mass Prospection, ainsi que les stubs `/sequences` et `/followup` (redirections dans [next.config.ts](next.config.ts)). Synthèse de la recherche sur les séquences et règles câblées : [__documentation/prospecting-playbook.md](__documentation/prospecting-playbook.md).

- **Sections** (barre unique, [app/prospecting/_components/shell/](app/prospecting/_components/shell/)) : **Campaigns**, **Quick email** (emails ponctuels hors campagne), **Prospects** (base perso, toutes campagnes), **Tasks** (étapes manuelles du jour), **Replies** (qui a répondu, lecture seule), **Playbook** (personas, templates, best practices, connaissance Notion, liste "do not contact"). Pastille de santé de la boîte d'envoi (limite du jour, pause, synchro des réponses) et bouton "New campaign".
- **Quick email** (`/prospecting/quick`) : quelques prospects (25 max) trouvés dans Apollo ou HubSpot, un email personnalisé chacun (recherche + IA, même règle d'or), édité puis envoyé à la main, un par un ou "Send all". Pas de séquence ni de relance. Chaque lot est une campagne `kind = quick` à une seule étape, cachée de la liste des campagnes : l'envoi passe par le moteur (dédup avec les séquences, suppression, mode d'envoi, quota de la boîte, HubSpot, `outreach_log`) et les réponses remontent dans Replies.
- **Campagne** (`/prospecting/campaigns/[id]?tab=`) : Sequence | Prospects | Review | Settings | Report. Création en 3 temps (persona, point de départ : séquence recommandée / IA / template / vide, nom + objectif).
- **Sources** (tiroir "Add prospects") : Apollo (presets persona, recherche gratuite, emails pro révélés au crédit après check HubSpot gratuit), HubSpot (filtres + recherche en langage naturel), CSV / Excel (parser robuste, mapping, colonnes custom en `{{custom.x}}`), saisie manuelle et collage (URLs LinkedIn résolues via Bright Data), listes sauvegardées, Watch List. **Precheck** avant ajout : doublons, déjà en séquence chez n'importe quel rep (bloquant), contacté par l'équipe depuis moins de N jours, client existant, liste de suppression, email manquant.
- **Séquence** : timeline verticale (glisser-déposer, délais en jours d'envoi), étapes Email (nouveau thread ou réponse dans le thread), LinkedIn (visite, invitation, message), appel, tâche. Étapes manuelles = tâches dans Tasks (aucune automatisation LinkedIn). Chaque étape : IA par prospect (angle preset + consignes) ou template à variables. Score **Sequence health** + checks par message ([lib/prospecting/lint.ts](lib/prospecting/lint.ts)). Templates système "Sales leaders, AI roleplay" et "HR & L&D".
- **Personnalisation IA** : recherche par prospect mise en cache (profil et posts LinkedIn, actus, offres d'emploi sales, historique HubSpot, envois passés), brief Haiku, puis Sonnet écrit **toute la séquence en un appel** (cohérence, nouvel angle à chaque touche). Connaissance Coachello = snapshot des pages Notion (Messaging & prospecting, 2026 positioning, Client case studies, AI coaching & role-play) synchronisé depuis Playbook > Knowledge. **Aucun chiffre ni client inventé** : seuls les proof points du persona, le roster clients et les faits de recherche sourcés sont autorisés.
- **Review** : file de validation (raccourcis J/K/A), édition inline, régénération d'une étape avec consigne, versions, provenance. Par défaut rien ne part sans approbation.
- **Envoi** : cron toutes les 10 min, depuis le Gmail du rep (ou une boîte dédiée sur domaine secondaire, recommandé), dans la fenêtre de la campagne (lun-jeu 08:30-17:30 Europe/Paris par défaut), quotas par boîte et par campagne, envois étalés, relances **dans le même thread**, arrêt automatique sur réponse (et sur réponse d'un collègue du même domaine), pause sur absence, bounce guard. Création des contacts manquants + log des emails et réponses dans HubSpot (désactivable).
- **Personas** : `hr_ld` (CHRO, VP People, L&D) et `sales_leaders` (CRO, VP / Head of Sales, Sales Enablement : offre AI roleplay), éditables dans Playbook et partagés par l'équipe ([lib/prospecting/personas.ts](lib/prospecting/personas.ts) = seed).
- **Visibilité** : campagnes strictement personnelles ; la dédup des séquences est globale (un prospect ne peut être en séquence active que chez un seul rep, index unique en DB).

**Conventions de mesure (Report, KPIs)** :
- *Contacted* = au moins un email envoyé. *Reply rate* = réponses humaines / contactés (auto-réponses et bounces exclus). *Bounce rate* = hard bounces / emails envoyés. Une réponse est attribuée au dernier email envoyé avant elle. *Meetings* = outcome "Meeting booked" posé à la main (fiche prospect, tâche).
- **Pas de tracking d'ouverture ni de clic** (pixel = spam, et Apple Mail Privacy Protection fausse les ouvertures) : le KPI nord est le taux de réponse.
- Un chiffre dont la source a échoué s'affiche "Error", jamais 0.

**Réponses : aucun traitement, aucune IA (volontairement)**. Toute réponse humaine (le prospect ou un collègue du même domaine), quel que soit son contenu, arrête la séquence et envoie un **DM Slack** au rep (qui, campagne, début du message, lien). Le rep la traite dans Gmail ou la transmet à un sales. Les auto-réponses (absence, détectées par les en-têtes email) mettent la séquence en pause 5 jours d'envoi sans notifier ; les bounces arrêtent la séquence et passent l'adresse en "do not contact". L'onglet **Replies** est une simple vue en lecture seule (qui a répondu, message, emails envoyés avant, lien "Open in Gmail"), badge = réponses depuis la dernière visite. Une demande de désinscription n'est pas détectée automatiquement : "Do not contact" dans la fiche prospect.

**Détection des réponses** (scope `gmail.readonly`) : Gmail History API depuis le dernier curseur, repli par threads si l'historique a expiré (50 threads max par tick + recherche `from:` sur 7 jours). Limites : une réponse envoyée à un autre alias ou sur LinkedIn / par téléphone doit être marquée à la main ("Mark as replied") ; seule l'adresse principale de la boîte compte comme "moi" (un envoi depuis un alias dans le thread est vu comme une réponse) ; latence max ~10 min ("Check now" force la synchro) ; pas de modification de labels Gmail. Une réponse manuelle du rep dans le thread met la séquence en pause.

**Boîte d'envoi dédiée** (`/api/gmail/connect?purpose=sender`, provider `gmail_sender`, state OAuth signé) : l'écran de consentement Google doit être en mode External (ou le compte ajouté en test user) pour accepter un compte d'un autre domaine que coachello.io.

**Mise en route** : appliquer [supabase/migrations/prospecting_v2.sql](supabase/migrations/prospecting_v2.sql), puis "Sync from Notion" dans Playbook > Knowledge, valider les proof points des personas, et passer `PROSPECTING_SEND_MODE` à `allowlist` (test) puis `live`.

Chaque email envoyé est aussi tracé dans `outreach_log` (source `prospecting` pour les séquences et Quick email, `prospecting_quick` pour l'email ponctuel du tiroir prospect), ce qui alimente les badges "X échanges" et l'historique Watch List. Les tables `mass_campaigns` / `mass_campaign_emails` restent en lecture seule (historique).

> **Market Intel (retiré)** : la feature de signaux de marché (`/intel`, table `market_signals`, alertes Slack) a été supprimée. Les pages `/intel` et `/enrichment` n'existent plus. La construction de listes de prospects vit désormais dans la Watch List (onglet **Lists**, voir ci-dessous) et alimente Mass Prospection.

### Signals (`/signals`)

**10 signaux de marché par jour, chacun avec quelqu'un à qui écrire.** Feed en pile de cartes (swipe droite = agir, gauche = ignorer), alimenté par un cron quotidien (05:00 UTC).

Le principe qui gouverne tout le pipeline : **un signal n'entre dans le feed que si on sait déjà à qui écrire**. Un signal sans lead joignable est jeté et le sweep descend le classement jusqu'à en trouver 10 qui en ont un.

**Le sweep** ([lib/signals/run-sweep.ts](lib/signals/run-sweep.ts)) :
1. **Scan marché global** ([queries.ts](lib/signals/queries.ts), [sources.ts](lib/signals/sources.ts)) : ~36 requêtes Google News (France, US, UK, DACH, Espagne, Italie, Benelux, Nordics) x 5 familles d'évènements (levées, nominations RH, restructurations, scaling, programmes leadership) + 10 thèmes de posts LinkedIn. Il n'y a **plus de balayage compte par compte** de la watchlist : on surveille des évènements, pas des sociétés.
2. **Scoring Claude** ([classify.ts](lib/signals/classify.ts), Haiku, batches parallélisés) sur 5 critères : fit ICP société, force du fait, fenêtre d'achat, fraîcheur, fiabilité source. Seuil `MIN_SCORE`.
3. **Rattachement** aux comptes déjà suivis ([resolve-company.ts](lib/signals/resolve-company.ts)) : donne gratuitement le domaine officiel et les contacts CRM.
4. **Dédup** à 3 niveaux (URL canonique, empreinte sémantique `content_key`, recouvrement de titres).
5. **Enrichissement lead** ([enrich-lead.ts](lib/signals/enrich-lead.ts)) : voir ci-dessous.
6. Insert des 10 meilleurs + rétention 14 jours (plafond `CAP_LIVE` = 10 x 14).

**Trouver le lead** — on collecte tous les candidats possibles puis on garde le meilleur, jamais le premier trouvé (sinon un article de levée citant le CEO donnerait le CEO alors qu'Apollo a la DRH) :

| Priorité | Source | Ce qu'on obtient |
|---|---|---|
| 100 | Auteur d'un post LinkedIn | nom complet + profil, gratuit (le canal le moins cher) |
| 90 | Nominé ICP extrait de l'article (Haiku) | nom complet + poste |
| 80 | Contact HubSpot ICP du compte | nom + **email réel vérifié** |
| 70 | Apollo ICP | prénom + poste + id **révélable** |
| 40-30 | Nominé ou contact hors ICP | dernier recours |

**Emails** : devinés au sweep par pattern société ([email-pattern.ts](lib/signals/email-pattern.ts), gratuit, pattern appris sur de vrais contacts HubSpot du même domaine). Le **reveal Apollo payant (1 crédit) n'a lieu qu'au clic** sur "Generate email", jamais pendant le sweep. `lead_revealed_at` empêche de repayer si on rouvre la modale. La carte affiche la fiabilité : *verified* (CRM), *deduced* (pattern), *assumed* (first.last par défaut), *reveal on act*.

> ⚠️ **Contrainte Apollo à connaître** : `mixed_people/api_search` masque le nom de famille (`last_name_obfuscated: "Bi***m"`) et ne renvoie **pas** le domaine de la société. Un lead Apollo est donc *révélable* mais son email n'est pas *devinable*. Vérifiable avec `npx tsx scripts/probe-apollo.ts`.

**Résolution du domaine** ([resolve-domain.ts](lib/signals/resolve-domain.ts)), du gratuit vers le payant : compte watchlist → HubSpot, HubSpot par nom, hôte de l'article, SERP "site officiel". Deux garde-fous indispensables, parce que le mode d'échec est silencieux et envoie un vrai mail à une vraie mauvaise adresse : une liste `PRESS_DOMAINS` (sinon on fabrique `prenom.nom@lesechos.fr`) et une vérification que le domaine ressemble au nom cherché (sans elle, "CMS Energy" matche "So Energy" à 0,896 pour un seuil fuzzy à 0,85).

**Tests** (aucun crédit dépensé, aucune écriture) :
- `npx tsx scripts/test-signals-enrich.ts --limit 20` — rejoue l'enrichissement sur l'historique et sort le **taux de survie**, le chiffre qui décide de la viabilité du pipeline.
- `npx tsx scripts/test-signals-sweep.ts --dry-run --only fr-funding` — pipeline complet sans insertion, `--only` pour itérer sans relancer 46 requêtes.
- `npx tsx scripts/test-signals-sweep.ts --dist` — distribution des scores, **à faire avant de figer `MIN_SCORE`** (la grille a changé d'échelle, le seuil actuel est une hypothèse).

Chaque signal porte son `query_id` : de quoi voir en base quelle requête produit et éteindre les stériles (`enabled: false` dans `queries.ts`).

### Clients (`/clients`)
Suivi des comptes post-signature (AM / Customer Success). À la signature d'un deal (webhook HubSpot closed-won), un client est créé, ses meetings Claap sont confirmés une fois par un humain, puis la fiche est enrichie par Claude à partir de HubSpot + transcripts Claap.

**Design des pages Clients (refonte UI du 2026-10-09, maquettes d'Arthur)** : **palette chaude** (fond beige, gris et lignes tirés vers le chaud, actions principales en **brun**), le **rose de la marque reste réservé aux alertes** (échéance "This week", badge "N to watch", bandeau handover, companies à confirmer, Tier 1). Limitée à `/clients` et `/clients/[id]` : tokens JS dans [app/clients/_components/theme.ts](app/clients/_components/theme.ts) (mêmes clés que `lib/design/tokens` + `primary`, `sand`, `warnTint`…), variables CSS redéfinies sous `.ch-warm` dans [globals.css](app/globals.css), classe posée par [app/clients/layout.tsx](app/clients/layout.tsx) (`display: contents`). Pour l'étendre à toute l'app, reporter ces valeurs dans `lib/design/tokens.ts` et `:root`.

**Liste `/clients`, deux vues** : par défaut la **liste simple** ([clients-table.tsx](app/clients/_components/clients-table.tsx) : **Tier**, owner, **Billed all time**, date de signature, santé, statut du handover ; triée par défaut par signature la plus récente, aucun appel HubSpot) ; la case **Advanced view** (mémorisée dans le navigateur) affiche la vue portefeuille ci-dessous. Les **cartes de chiffres** (Accounts, Billed all time, At risk, Needs attention, Renewal ≤ 120d, No AM / CS) et les filtres sont communs aux deux vues ; Renewal n'est cliquable qu'en vue avancée (seule à lire les dates HubSpot).
- **Tri par colonne (2026-10-08)** : dans les deux vues, **toutes les colonnes se trient en cliquant sur l'en-tête** (un tri par vue, non mémorisé). Premier clic dans le sens utile, le suivant inverse : nom, owner, Team (= AM) et Tier de A à Z / 1 à 3, santé croissante (pires d'abord), Contract end et Next step au plus proche (échéance This week > Next 2 weeks > This month > sans échéance), Billed all time et Signed on décroissants, Status dans l'ordre du cycle de vie (Error en tête, Handed over en bas). Les valeurs absentes (pas de tier, pas de santé, pas dans le sheet, pas d'AM…) restent **toujours en bas**, quel que soit le sens. Clés et valeurs de tri communes aux deux vues : `sortPortfolio` ([portfolio-table.tsx](app/clients/_components/portfolio-table.tsx)) ; bouton d'en-tête partagé `SortButton` ([data-table.tsx](components/ui/data-table.tsx)), avec `sortFirstDir` par colonne.

**Tier du compte (2026-10-08, demande d'Arthur)** : importance d'un compte, **saisie à la main** par l'équipe, pour que les agents sachent quels comptes comptent le plus. **Tier 1 = stratégique (priorité max), Tier 2 = important, Tier 3 = standard**, vide = pas encore classé.
- **Colonne dédiée** `clients.tier` (1-3, + `tier_set_by` / `tier_set_at`), pas un field de `fields_json` : l'enrichissement et le refresh IA ne l'écrasent jamais. Modifiable par **tout utilisateur connecté** ([PATCH /api/clients/[id]/tier](app/api/clients/[id]/tier/route.ts)).
- **Où** : colonne **Tier** modifiable en place dans les deux vues (pastille-sélecteur [tier-select.tsx](app/clients/_components/tier-select.tsx) : Tier 1 rose plein, Tier 2 rose clair, Tier 3 neutre, "Set tier" en pointillés ; pas d'orange/rouge, réservés au signal), **filtre Tier** dans les deux vues (All / Tier 1-3 / No tier), colonne triable (Tier 1 en tête, non classés en bas), et pastille modifiable en tête des chips du header de la fiche (qui l'a fixé et quand au survol). Le changement met à jour la liste en cache sans la recharger (pas de nouvel appel HubSpot).
- **Agents et CoachelloAI** : `search_clients` renvoie le tier de chaque compte et accepte un filtre `tier` (ré-appliqué au repêchage flou) ; sa description dit de traiter les Tier 1 en premier ; `get_client` le renvoie dans le bloc d'identité ([lib/chat/tools/clients.ts](lib/chat/tools/clients.ts)). La source "Client accounts" et le designer d'agents le mentionnent, pour qu'un agent puisse être cadré "comptes Tier 1 seulement".
- **Cadence minimale par tier (2026-10-09)** : business reviews, rdv physiques et moments de contact attendus par tier (Tier 3 = CSM only, pas d'AM). La règle vit **dans Notion** (*CSM & Account Management* > *Client tiers*, avec les définitions de comptage), pas dans le code. Le repo `Coachello.RAG` la route (registre et routage du guide) et le pack `client-360` dit comment la mesurer avec `get_client`, `search_clients` et l'activité HubSpot/Claap. Les rdv physiques ne sont pas mesurables : aucun outil ne lit le lieu des meetings. Rien n'est calculé ni affiché dans la page /clients. Un agent qui applique ces règles a besoin des sources "Client accounts" et "Notion". Non repris : le prompt des Next actions de la fiche.

**Vue portefeuille ("Advanced view", 2026-10-08, demande CSM "Can dreams be true?")** : les infos clés de Key insights côte à côte pour **prioriser** et faire les **points AM/CSM** sur un portefeuille commun.
- **Filtres** : My clients / Everyone, recherche, **Phase** (2026-10-09 : Onboarding / Running / Renewal / Not computed), Tier, et en vue avancée **AM et CSM cumulables** (options tirées des fiches chargées, + "Unassigned").
- **Cartes de chiffres** (sur la sélection filtrée), cliquables pour filtrer le tableau, teintées ambre / rouge seulement quand il y a quelque chose : Accounts, Billed all time (somme), At risk (nb + facturé all time des comptes rouges), Needs attention, Renewal ≤ 120d, No AM / CS.
- **Tableau** ([portfolio-table.tsx](app/clients/_components/portfolio-table.tsx)), **trié par défaut par santé croissante** (pires en haut, fiches non scorées en bas) : Account (+ statut tant que le handover n'est pas fait), **Tier** (modifiable, triable), **Phase** (colonne triable depuis le 2026-10-08 : Onboarding / Running / Renewal, calculée par `computeAccountPhase` et stockée dans la santé, "-" tant que la santé n'est pas calculée ; pas d'orange/rouge), Health (score, tendance, **principal risque** = driver le plus négatif), Billed (all time, + facturé de l'année dessous), Next step (1re action ouverte de la fiche, owner, échéance), **Last touch** (2026-10-09 : date et source du dernier contact HubSpot ou Claap, `health.last_contact_at` exposé par `toPortfolioItem` en `last_contact`, sans appel en plus ; "No activity" si aucune activité datée, "-" si santé pas calculée), Contract end, Team (AM / CS) ; toutes triables (cf. Tri par colonne). Pas de colonne Next billing (retirée le 2026-10-08) : la date reste saisie et visible dans Key dates sur la fiche.
- ⚠ **Aucun montant HubSpot dans la liste (2026-10-08, demande d'Arthur)** : les deux vues affichent le **facturé all time** (colonne Total du sheet revenue, onglet Historique), "Not in revenue sheet" / "Not in sheet" si la société n'y est pas (jamais 0) ; les sommes des pastilles ignorent ces comptes et le disent au survol ("-" si aucun n'est dans le sheet). Le montant du deal (`deal_amount`) reste en base pour la fiche, CoachelloAI et le handover. Le seul appel HubSpot de la liste ([fetchDealsContractInfo](lib/clients/hubspot-fields.ts), batch, vue avancée) lit `contract_end_date` ; en échec = bandeau + "HubSpot unreachable" dans Contract end, jamais une colonne vide.
- ⚠ **Contract end = HubSpot, sinon les échanges, jamais une règle de durée** ([resolveContractEnd](lib/clients/lifecycle.ts), même règle sur la fiche, dans la phase santé, la pastille Renewal ≤ 120d, les Next actions et les outils `search_clients` / `get_client` de CoachelloAI et des agents) : `contract_end_date` du deal HubSpot quand elle est valable ; sinon la date **trouvée dans les échanges** (field `planning.fin_contrat_le`, extrait par l'IA avec sa source, retenu à partir d'une confiance de 0.7), marquée **"from conversations"** avec la source au survol ; sinon "Missing in HubSpot". Le prompt n'accepte qu'une fin dite ou écrite (date, "licences valables jusqu'au…", durée + départ explicites), jamais déduite d'une durée habituelle. Une date **antérieure à la signature** est écartée et affichée **"Invalid in HubSpot"** (saisies fausses sur l'année au 2026-10-08 : Messika, VINCI, Fassi, FMS). L'édition dans Key dates part de la date trouvée et l'écrit dans HubSpot. Le HubSpot cleaner ne demande plus `contract_end_date` à l'IA (elle inventait "1-year term") : il propose la date des échanges s'il y en a une. Le field n'est rempli qu'à l'enrichissement ou à un refresh avec de l'activité nouvelle ; la phase stockée dans la santé suit au refresh suivant.
- ⚠ **Next billing est une saisie manuelle** (`clients.next_billing_date`, avec qui et quand), éditable dans Key dates sur la fiche : aucune source ne la donne (l'onglet "Factures" du sheet revenue ne contient que des factures émises). Rouge si dépassée, orange à 30 jours ou moins (`nextBillingToneOf`).
- **Lien manuel fiche -> sheet revenue (2026-10-09)** ([lib/clients/billing-link.ts](lib/clients/billing-link.ts), [route](app/api/clients/[id]/billing-link/route.ts)) : le billing est matché par nom (exact normalisé, puis l'un préfixe de l'autre), ce qui rate "Groupe iliad" / "Iliad" ou "Informa" / "ASCENTIAL (INFORMA)". "Not in sheet · Link" dans les deux vues de la liste, "Link a row from the sheet" dans la carte Billing, ou "Change" sous ses montants (pour corriger un match faux) ouvrent un sélecteur des lignes de l'onglet Historique : recherche, lignes lues aujourd'hui puis celles qui ressemblent au nom (mot distinctif commun) puis toutes, montants all time et année en cours, "Already on X" si une autre fiche lit déjà la ligne. **Multi-sélection** : plusieurs lignes = un compte, montants additionnés. Stocké dans `clients.billing_sheet_rows` (valeurs exactes de la colonne Company, avec qui et quand) ; **non vide, il remplace le match par nom partout** (enrichissement, refresh, Reload, cron hebdo, fusion) et le billing est recalculé tout de suite. "Use automatic match" revient au match par nom. Une ligne reliée puis renommée ou supprimée du sheet n'est jamais ignorée en silence : `billing.missing_rows`, carte en état "Linked row not found", et le cron / refresh écrivent cet état au lieu de garder l'ancien montant. Le billing dit d'où il vient (`match_source` "name" / "manual", `matched_rows`, affichés sous les montants : "Sheet row X · linked by hand"). Un sheet vide ou illisible n'écrase plus un billing connu (Reload en erreur, enrichissement et refresh gardent l'ancien).
- Pas de "potentiel" de compte ni d'open deals (écarté le 2026-10-08). Logique de mapping pure : [lib/clients/portfolio.ts](lib/clients/portfolio.ts).

**Fiche client v2 (`/clients/[id]`, 2026-10-01)** : header sticky + 4 onglets pleine largeur (`?tab=` dans l'URL). Maquette validée : artifact "Client Page v2".
- **Header** : avatar, nom, badge santé, **Tier** (modifiable), puis une ligne de texte "AE … · AM … · CS … · Signed … · Billed …" (rôles fusionnés quand c'est la même personne : "AE/AM Mehdi Bruneau" ; AM et CS cliquables pour les changer à tout moment, ou faire le handover s'ils ne sont pas assignés ; **Billed** = facturé lifetime, colonne Total du sheet revenue, pastille "Billed unknown" si la société n'y est pas, jamais 0 ; plus le montant du deal, figé à la signature). À droite : "Updated X ago" (cliquable : popup du dernier refresh), **Refresh**, et le menu **⋯** (Change AM / CS, Draft missing-info email, Create video, Analyzed meetings, Last refresh details, Show onboarding checklist, Open in HubSpot ; admin : Re-run enrichment, Delete). Onglets texte, soulignement foncé, compteur ambre clair.
- **Bandeau handover** : rose plein, sur tous les onglets, tant que l'AM/CS n'ont pas été notifiés ("Do the handover so the CSM is notified and has the data").
- **Key insights** (lecture en un coup d'œil, l'actionnable en haut, retour CSM V1). **1. "Je suis alerté"** : une seule carte **Client health**, teintée de la couleur du statut (score en grand cliquable vers le popup "How is this computed?", aussi ouvert par le (i) à côté du statut ; phase du compte, delta, courbe des derniers refresh avec date et score au survol, phrase IA éditable coupée à 2 lignes avec "Show more", signaux en une ligne "Recent contact · meetings · …" (en rouge ceux qui coûtent des points, source cliquable), avertissement "Partial data" si une source était illisible), avec les **Watch points** sur son côté droit (3 courts, générés au refresh, numérotés, badge rose "N to watch" ; état vide en vert). **2. "J'agis"**, colonnes indépendantes (chaque carte à sa hauteur naturelle) : à gauche **Next actions** (1 à 3 ; case ronde à cocher = fait, titre, "why", source datée, owner et échéance à droite ; seul le tag "This week" est rose) puis **Company news** (2 importantes, "Some news sources are unavailable · details" si une source a échoué, "See all N" vers Knowledge). Plus de carte What's new (retirée le 2026-10-08, doublon avec Knowledge > Recent activity) ; à droite **Billing** (CA de l'année, YoY, lifetime, barres par année avec l'année en cours en noir, dates de contrat HubSpot) puis **Key dates** juste dessous dans l'ordre chronologique (Signed, Kickoff, Last touch, Next billing, Contract end). **Fin de contrat colorée** (`contractEndTone`, Key dates et Billing) : orange à 120 jours ou moins, rouge à 30 jours ou moins et une fois terminé. Page volontairement courte : le détail du dernier refresh (compteurs par source, champs modifiés avec Undo) est dans une popup ("Updated X ago" ou menu ⋯). Règle couleur : rouge / ambre / rose réservés au signal (santé, fin de contrat, watch points, infos manquantes, échéances).
- **Knowledge** (référence, refonte 2026-10-09 "Proposition 2") : **sidebar à gauche** (Account : Goals & expectations, Program scope, Contacts, IT & access, Planning ; History : Deal recap, Context & history, Meetings, Recent activity, Company news ; Tools : Coach brief) et **une section affichée à la fois** à droite, en pleine page (les cartes perdent leur cadre via `<BareCards>`, [ui.tsx](app/clients/[id]/_components/ui.tsx)). Pastille orange sur une section dont un champ requis ou recommandé est vide (`hasMissingKeyField`), compteurs sur Meetings et Company news. La section choisie est dans l'ancre de l'URL (`?tab=knowledge#k-contacts`) : les liens de CoachelloAI et le "See all" de Company news ouvrent directement la bonne ; ⚠ les ids `k-…` sont ces ancres, ne pas les renommer. Contenu : **IT & access** (mode d'accès SSO / magic link, provisioning CSV / SCIM / SIRH, canal Slack / Teams + statut de l'app, visio, questionnaire sécurité, DPA, whitelisting email, résidence des données, contact IT), Recent activity (**activité interne seulement**, les news ont leur section), **Deal recap** (catégories dépliables avec compteur ; **Pain** en tête puis "How the deal was closed", ouverts par défaut. Le pain = ce qui a poussé l'entreprise à s'intéresser au coaching, distinct des triggers qui l'ont fait signer maintenant ; Haiku le tire des meetings Claap et HubSpot, plus la qualification **Need / Need detailed** de l'AE lue en live et recoupée avec les meetings ([deal-recap.ts](lib/clients/deal-recap.ts)). Les recaps d'avant le 2026-10-29 n'avaient pas de pain : le prochain Refresh (bouton ou cron hebdo) le génère quand il manque, avec le même prompt, et n'ajoute que ce champ (rattrapage immédiat possible : [scripts/backfill-recap-pain.mts](scripts/backfill-recap-pain.mts)). Repris dans le contexte de la checklist, du Video Studio et de CoachelloAI via `deal_recap`), **Context & history** (dont Required languages et Geographic regions, sortis de Contacts), **Contacts** (cartes ; nom cliquable vers la fiche HubSpot et icône LinkedIn : profil `hs_linkedin_url` si HubSpot l'a, sinon recherche nom + société, via `GET /api/clients/[id]/contact-links`, chargé quand la section s'affiche). **Ordre "entonnoir" dans chaque section** : valeurs courtes en haut (enums, Yes/No, dates), listes et textes longs en bas, champs liés gardés ensemble ; l'ordre est fixé par section dans [knowledge-tab.tsx](app/clients/[id]/_components/tabs/knowledge-tab.tsx) (un field ajouté à `SECTION_DEFINITIONS` doit y être placé). Colonne des libellés étroite pour laisser la place au texte, pourcentage de fiabilité à droite. **Listes en puces** (Add-on offers, KPIs…) ; pastilles seulement pour les champs `display: "tags"` (langues, zones) ; un texte écrit en plusieurs lignes ou avec des "•" passe aussi en puces. ⚠ Le reset Tailwind retire le `list-style` des `<ul>` : la puce est un caractère explicite. Dans une section, la valeur clé reste visible et le détail se déplie au clic (Yes/No puis détails des `bool_with_details`, "Access: SSO" puis le fournisseur, provisioning puis ses détails, textes longs coupés à 2 lignes).
- **To do** : "N left to complete" + progression de l'onboarding, handover, carte **"N key infos missing"** (une pastille par champ requis ou recommandé, groupées Contacts / IT & access / Program / Planning / Goals / Context ; requis = pastille ambre pleine, recommandé = contour, rempli = vert ; filtre All / Required only ; **cliquer une pastille l'ouvre en édition juste dessous** ; bouton "Draft email to request them"), checklist d'onboarding **repliée par défaut** ("x of y done"). Compteur sur l'onglet tant qu'il reste un item (source : [lib/clients/todo.ts](lib/clients/todo.ts)).
- **HubSpot cleaner** : champs du deal vides dans HubSpot, en cartes sur deux colonnes (Qualification, Deal information, General information, Contract & billing ; 5 champs par carte puis "Show N more fields"), une ligne par champ (libellé, valeur préremplie par "Suggest values", bouton ✓ qui écrit dans HubSpot après confirmation). Compteur tant qu'il en manque ; HubSpot injoignable = état d'erreur explicite (onglet ambre), jamais "tout est propre".

**Program scope : un programme = une carte (2026-10-26, retour CSM)** ([lib/clients/programs.ts](lib/clients/programs.ts), [program-scope-panel.tsx](app/clients/[id]/_components/program-scope-panel.tsx)). Le churn et le pilotage se suivent **par programme**, pas par compte : un programme peut aller bien et un autre être à risque, l'un tourner en run et l'autre être en onboarding. L'ancien bloc unique `fields_json.program_scope` (un seul nom, un seul type) est remplacé par `clients.programs` (un objet par programme).
- **Knowledge > Program scope** : en haut un **kanban** Not started / Set up / POC / Live / Turned off (drag-and-drop natif ; le statut se change aussi au clavier dans la carte ; pastilles selon le type : "Human · 7 sessions · Tripartite", "AI · Role-play · Certification"), dessous **une carte par programme** (Live d'abord, Turned off replié) avec ses champs clés puis "More details", et les Next actions rattachées. Renommer (l'ancien nom passe en alias), "Not a program" (supprimé, jamais redétecté : `declined_program_names`), "Add program", "Detect programs" / "Re-detect".
- ⚠ **Les champs dépendent du type** (`PROGRAM_FIELD_DEFINITIONS` + `programFieldApplies`, [types.ts](lib/clients/types.ts) ; validés avec Juliette, CSM, le 2026-10-26, à partir de la base Notion) :
  - *socle* (tous) : statut et raison, **type Human / Hybrid / AI**, objectif, population, participants prévus, dates, cohortes, langues, risque et raison, add-ons ;
  - *coaching humain* (Human, Hybrid) : programme du catalogue (First-time Manager, Women's Leadership, Flash…), sessions par coaché, durée du parcours, **session à plusieurs** (None / Tripartite / Quadripartite, ex-tripartite + quadripartite), pool de coachs (Standard / Executive), coachs internes, assessments (self, impact, Flash 360), crédits / licences ;
  - *IA* (AI, Hybrid) : modules (Role-play, AI coach), contexte client intégré ;
  - *role-play* (module Role-play coché) : **type de programme Upskilling / Assessment debrief / Certification**, contenu (catalogue / custom / mixte), scénarios, compétences, grille d'évaluation ;
  - *IA seule* : déploiement (Standalone / Embedded / Annual licenses), licences et durée.
  - Programmes stockés avec les premiers champs (tripartite, quadripartite, auto-assessment, flash feedback, format) : convertis à la lecture et à la prochaine fusion (`upgradeProgramFields`, [programs.ts](lib/clients/programs.ts)).
  - Type inconnu = socle seul. Une valeur hors du type n'est jamais effacée, juste masquée (elle revient si le type change) ; la détection IA ne remplit que les blocs du type (tool `client_programs`, seul le socle est exigé). Format (texte / voix / avatar) et parcours écartés par la CSM. Requis dans To do : type, population, sessions par coaché (humain), modules IA (IA).
- **Définitions des statuts** : *Not started* = engagé (signé ou confirmé) mais set-up pas commencé ; *Set up* = onboarding en cours (scoping, config plateforme, comms, staffing coachs, kickoff planifié), pas encore de coachés en session ; *POC* = pilote sur un périmètre restreint, décision de déploiement à venir ; *Live* = coachés en sessions ; *Turned off* = terminé, en pause, annulé ou non renouvelé.
- **Détection IA** : appel Sonnet dédié (`client_programs`), même contexte que l'extraction des fields (HubSpot, deals liés, Claap, Slack), lancé **en parallèle** au refresh (s'il y a du nouveau) et à l'enrichissement. Une **nouvelle édition / vague / cohorte = le même programme** (alias), un atelier ou une option = add-on, une idée seulement pitchée n'est pas un programme. Indices donnés au modèle : noms du deal et des deals liés, programmes du coach brief, ancien bloc unique. L'IA renvoie l'id des programmes connus : le kanban reste stable.
- ⚠ **Manuel vs IA** : chaque attribut est un `ClientFieldValue` et suit la règle des fields (`mergeFieldValue`, [merge-fields.ts](lib/clients/merge-fields.ts)) : **un statut déplacé à la main tient** jusqu'à une source datée après le déplacement (confiance ≥ 0.7), marqué "replaced a manual edit" dans le report. L'IA ne vide jamais un attribut, ne renomme jamais un programme et ne supprime jamais un programme qu'elle ne renvoie plus (sauf s'il ne tenait qu'à un meeting retiré). Les programmes sont relus juste avant l'écriture du refresh : un drag pendant le refresh n'est pas écrasé.
- **Première détection** : toute fiche jamais détectée (`programs_detected_at` null) l'est au refresh suivant, **même sans activité nouvelle** (le cron du lundi fait le backfill, ou "Detect programs" tout de suite). Les éditions manuelles de l'ancien bloc passent sur le programme correspondant ; sans programme trouvé, l'ancien bloc devient le premier programme.
- **Ailleurs** : Next actions rattachées à un programme (`program_id`, pastille violette dans Key insights) ; To do liste les manques par programme non arrêté, parmi les champs de son type ; checklist onboarding, message de handover, email "infos manquantes" et ranking des news lisent les programmes via [program-summary.ts](lib/clients/program-summary.ts) (type du compte = celui des programmes actifs, plusieurs types = Hybrid ; repli sur l'ancien bloc tant qu'une fiche n'est pas détectée) ; coach brief régénéré si un programme arrive ou change de type, population, sessions, tripartite ou dates ; `get_client` renvoie un objet par programme (section `program_scope`), `search_clients` un résumé par compte avec filtres statut / type / risque, pour CoachelloAI comme pour les agents ; fusion de fiches = programmes des deux, dédoublonnés par nom.
- ⚠ **Pas d'adoption** : statut et risque sont des jugements IA tirés des échanges, pas une mesure d'usage. L'adoption par programme (sessions, coachés actifs, usage RP) viendra de l'accès à la **DB plateforme** ; les notifications Slack #2x-booking-notifications ne sont volontairement pas utilisées.

**Refresh** ([lib/clients/run-refresh.ts](lib/clients/run-refresh.ts)), bouton ou cron hebdo du lundi :
- **Sources** : nouveaux meetings Claap (domaine participant / titre) **retenus automatiquement, sans popup** (retirables via "Not this account", exclus ensuite définitivement) ; HubSpot (engagements deal + **deals liés** + **companies du compte**, voir ci-dessous) ; **Slack** ([lib/clients/slack-context.ts](lib/clients/slack-context.ts)) : **canaux dédiés reliés à la fiche** (`clients.slack_channels`, voir ci-dessous), lus en entier via le bot ; **#12-everything-clients lu par défaut** (messages qui citent le client + tout leur thread) ; mentions ailleurs (hors canaux de flux auto `0x-`, `1y-`, `2x-`…) ; **news** : Tavily + Google News (Bright Data), triées par Haiku "important pour le compte" (leadership, restructuration, M&A, résultats, expansion…) avec une phrase "why it matters", doublons supprimés, historique 12 mois et badge New.
- **Fields** : si du nouveau, ré-extraction de **tous** les fields. Règle de merge ([lib/clients/merge-fields.ts](lib/clients/merge-fields.ts), aussi utilisée par le re-run d'enrichissement) : un field IA est remplacé si la nouvelle valeur est non nulle et différente ; **une édition manuelle n'est remplacée que par une source datée après l'édition** (`evidence_at` > `updated_at`, confiance >= 0.7), signalée "replaced a manual edit" dans le report, avec Undo.
- **Aussi** : health + Next actions recalculés à chaque fois ; coach brief régénéré si périmètre / planning / langues changent (sauf retouche manuelle, `coach_brief_edited_at`) ; suggestions HubSpot régénérées ; billing resynchronisé (en lot côté cron). Le deal recap n'est pas régénéré, sauf son **pain** s'il manque (seul ce champ est ajouté).
- **Retrait d'un meeting Claap** : corbeille dans le popup "Claap meetings analyzed" (bouton info du header, confirmation inline) ou "Not this account" de What's new, tous deux via [decline-meeting](app/api/clients/[id]/decline-meeting/route.ts). Marche aussi pour un meeting analysé par Sales Coach sous le deal (ou un deal lié). Le recording passe dans `declined_claap_recording_ids` : exclu définitivement du contexte (indexés comme discovery, refresh comme re-enrich), de la timeline de la fiche, du popup et de CoachelloAI. Un refresh part aussitôt (`removedRecordingIds`) : **ré-extraction forcée des fields** même sans activité nouvelle, et un field IA dont la source était ce meeting prend la nouvelle valeur **ou se vide** (exception à "on ne blanchit jamais" du merge) ; ses étapes sortent de la timeline du deal recap (le reste du recap n'est pas régénéré). La page suit ce refresh comme le bouton Refresh.
- **Report par source** (`last_refresh_report.sources`) : une source en échec s'affiche "not reachable", jamais comme un 0. Le popup liste aussi les deals HubSpot lus (`sources.hubspot.deals`).
- **Canal Slack dédié (2026-10-27)** : un canal n'est relié à une fiche **que si l'app CoachelloHQ (le bot) en est membre**. Pas d'auto-join (visible de tous les membres) et plus de lecture d'un canal client via la recherche du user token. Au 2026-10-27 l'app n'est que dans **un seul canal client (#engie)** sur 106 canaux : #adyen, #coachello-adyen, #messika… ne sont plus lus en entier tant qu'on ne l'y invite pas (`/invite @CoachelloHQ`). Leurs messages qui citent la société restent lus via la recherche de mentions.
  - **Au refresh** : les canaux dont le nom ressemble à la société (même score qu'avant, hors canaux de flux auto) et où l'app est membre sont **reliés automatiquement** (`source: "auto"`, 3 canaux max au total). Ceux où elle n'est pas sont remontés dans le report (`sources.slack.unjoined`, "invite CoachelloHQ, the next refresh links it"). Un canal relié depuis le dernier passage est lu sur **90 j** et son historique compte comme nouveau (ré-extraction des fields). Canal renommé : le nom suit (l'id ne change pas). App retirée d'un canal relié : note explicite dans le report, le lien reste.
  - **À la main** : la mention du canal dans le header de la fiche ("#engie", ou "No Slack channel") ouvre le sélecteur ([slack-channel-modal.tsx](app/clients/[id]/_components/slack-channel-modal.tsx), route [slack-channels](app/api/clients/[id]/slack-channels/route.ts)). Canaux qui ressemblent au compte en tête ; ceux où l'app n'est pas sont grisés ("Invite CoachelloHQ first"), un canal privé n'apparaît qu'une fois l'app dedans. **Link** vérifie l'appartenance en live (`conversations.info`), relie le canal (`source: "manual"`) et lance un refresh qui le lit. **Unlink** le retire et l'exclut définitivement de la détection pour cette fiche (`declined_slack_channel_ids`), sans refresh.
  - **"No dedicated Slack channel"** : affiché dans le bandeau pendant un refresh (avec "Link one") et dans le popup "Last refresh" (pastille dans la ligne des sources + "Link a channel"), quand aucun canal n'est relié.
  - Fusion de fiches : union des canaux, un Unlink sur l'une l'emporte.
- ⚠ **Compte = plusieurs companies et deals HubSpot**. Une fiche pointe sur le deal Sales signé, mais le suivi vit ailleurs : le workflow HubSpot du closed won crée un deal **Customer Success** (associé au deal Sales) où passent emails, notes et meetings Claap, et un même client est souvent éclaté sur plusieurs companies (doublon sans nom créé par le domaine email des contacts, ex. Messika / messikagroup.com ; plusieurs companies sur engie.com ; filiales VINCI Construction, Marrel pour Fassi). Enrichissement, refresh et préparation des meetings lisent donc (contacts, engagements, meetings Claap) :
  - **Companies du compte** : celle du deal + `clients.account_companies`. **Au refresh**, [lib/clients/account-discovery.ts](lib/clients/account-discovery.ts) cherche les autres companies du client : même domaine web que la company du deal, domaine email porté par **au moins la moitié** des contacts (une contact Opella encore en @sanofi.com ne fait pas entrer Sanofi), ou nom contenant **tous** les mots distinctifs du compte en mot entier (ENGIE → "ENGIE Impact", "Groupe Engie" ; Allianz Trade → pas "Allianz Partners"). Seules les companies actives sur 180 j, 5 max par refresh. Pas d'IA : le nom se normalise de façon déterministe (mêmes tokens que la discovery Claap) et le signal décisif est souvent le domaine (le doublon Messika n'a pas de nom). Elles sont **ajoutées tout de suite** (statut `pending`, leur historique déclenche une ré-extraction des fields) et listées dans un **panneau en haut à droite** de la fiche : **Keep** (`confirmed`) ou **Remove** (exclue définitivement via `declined_company_ids`, puis refresh sans elle). Retirables aussi plus tard depuis le popup "details".
  - **Deals du compte** (`resolveLinkedDeals`, [lib/hubspot.ts](lib/hubspot.ts)) : les deals **associés** au deal du client (tout pipeline) + **tous les deals** des companies du compte. Une seule profondeur, 10 max (liens explicites d'abord, puis Customer Success, puis les plus récents). Un deal sans company associée (ex. "Engie" 2023, closed lost) n'est pas trouvé : l'associer à la company dans HubSpot.
  - Le popup "details" du refresh liste les deals et companies lus (`sources.hubspot.deals` / `companies`).
- **Fusion de deux fiches** ([lib/clients/merge.ts](lib/clients/merge.ts), menu ⋯ > Admin > "Merge with another page", admin-only comme la suppression). Pour un compte éclaté sur deux fiches : deux deals closed-won (renouvellement, Temenos) ou deux companies HubSpot (ENGIE / Groupe Engie : l'une a l'activité HubSpot, l'autre matche le sheet revenue, aucune n'est juste). La modale propose d'abord les doublons probables (même company HubSpot ou mot distinctif commun), puis fait choisir la fiche gardée (une fiche non analysée ne peut pas absorber une fiche analysée). La fiche gardée absorbe l'autre, **supprimée** :
  - son deal entre dans `merged_deal_ids` : lu comme lien explicite à chaque enrichissement / refresh (contexte HubSpot, meetings Claap indexés, timeline), et compté comme déjà importé par le webhook closed-won et l'import historique (sinon la fiche supprimée reviendrait) ;
  - sa company entre dans `account_companies`, confirmée (`reason: "merged"`, lève un ancien Remove) ;
  - **sheet revenue matché sur tous les noms du compte** (`billingNamesOf`, [billing-link.ts](lib/clients/billing-link.ts), partout : fusion, refresh, enrichissement, cron, Refresh billing) ; deux lignes distinctes du sheet sont additionnées, `match_key` les liste ("ENGIE + Vinci"). Si l'une des deux fiches a un **lien manuel** (voir plus haut), le compte fusionné garde un lien manuel : l'union des lignes reliées et de celles trouvées par nom pour l'autre (`mergedBillingLink`). Si le sheet ne répond pas, la fusion garde un billing déjà matché plutôt qu'un "absent du sheet" ;
  - meetings Claap (confirmés, découverts, retirés : un retrait l'emporte) et checklist onboarding réunis ; AM/CS, prochaine facturation, coach brief, deal recap et **fields vides** pris de la fiche absorbée seulement là où la gardée n'a rien (`fillEmptyFields`) ; tier = le plus important des deux ; vidéos rattachées à la fiche gardée ; prospecting continue de voir la fiche absorbée comme cliente ;
  - puis **refresh avec ré-extraction forcée** (`reextract`) : santé, Next actions et fields recalculés sur le compte complet ;
  - la row absorbée est gardée entière dans `merged_clients[].snapshot` (retirée de la réponse de la fiche) : pas de bouton "défaire", mais une fusion se défait à la main.

**Next actions** ([lib/clients/insights-ai.ts](lib/clients/insights-ai.ts)) : 1 à 3 actions, cadrées par la phase du compte ([lib/clients/lifecycle.ts](lib/clients/lifecycle.ts) : onboarding / running / renewal à moins de 120 j de la fin de contrat, HubSpot ou trouvée dans les échanges, voir Contract end ci-dessus), à partir des 45 derniers jours (meetings, emails/notes HubSpot, Slack, news importantes, next step HubSpot). Les actions faites (Done) restent stockées 30 j et ne sont pas reproposées.

**Health score** ([lib/clients/health.ts](lib/clients/health.ts), v2 du 2026-10-02) : `score = clamp(50 + points des 6 signaux, 0, 100)`, green >= 70, yellow 40-69, red < 40. Recalculé à chaque enrichissement et refresh. Le popup de la carte montre la décomposition complète (chaque signal, tous ses paliers, celui atteint, la source).
- **Dernier contact** (email, call ou meeting HubSpot, meeting Claap ; **les notes HubSpot ne comptent pas**, elles sont internes ; les meetings futurs non plus). Seuils selon la phase ([lib/clients/lifecycle.ts](lib/clients/lifecycle.ts)) : onboarding et renewal +20 jusqu'à 14 j, +5 jusqu'à 30 j, -10 jusqu'à 60 j, -25 au-delà ; running +20 / +5 / -10 / -25 à 21 / 45 / 90 j ; aucun contact -15.
- **Meetings Claap sur 90 j** : 3+ +15, 2 +5, 1 -5 (0 en running : un meeting par trimestre est normal), aucun -15.
- **Activité HubSpot sur 30 j** (emails, calls, notes, meetings, deal + deals liés + companies du compte) : 5+ +10, 1 à 4 0, aucune -5.
- **Interlocuteurs client actifs sur 90 j** (participants présents aux meetings Claap + expéditeurs d'emails entrants, hors coachello.io et no-reply) : 3+ +5, 2 0, un seul -10 (champion fragile), aucun 0 (déjà pénalisé par le dernier contact).
- **Ton des derniers meetings** : Haiku lit les 3 derniers meetings des 90 j (recap, sinon transcript) et juge le client : positif +10, neutre 0, négatif -15, avec une phrase de justification (`judgeRecentTone`, [lib/clients/health-summary.ts](lib/clients/health-summary.ts)). Tourne avant le score ; la phrase de synthèse est générée après.
- **News à risque sur 90 j** : leadership, restructuration ou M&A d'importance haute : -10.
- ⚠ **Une source illisible ne coûte jamais de points** : HubSpot ou Claap en panne (ou juge de ton en échec), les pénalités des signaux qui en dépendent sont neutralisées et marquées "Not scored", les points positifs restent (ce qu'on a vu est vrai), et la carte affiche "Partial data" (`health.data_gaps`). La discovery Claap remonte désormais ses erreurs au lieu de renvoyer une liste vide.
- Les fiches calculées avant la v2 n'ont pas de décomposition : le popup le dit et invite à rafraîchir.

Enrichissement auto contrôlé par `CLIENTS_AUTO_ENRICH` / `CLIENTS_ENRICHMENT_DEAL_WHITELIST`. Modèle Claude configurable via la clé `clients` (admin > Modèles IA).

> **À appliquer** : migration [clients_account_companies.sql](supabase/migrations/clients_account_companies.sql) (`account_companies`, `declined_company_ids`). Sans elle, les deals liés sont lus mais aucune autre company n'est rattachée au compte et le panneau ne s'affiche pas (Keep / Remove répondent que la mise à jour de la base n'est pas faite).

> **À appliquer AVANT de déployer** : migration [clients_programs.sql](supabase/migrations/clients_programs.sql) (`programs`, `declined_program_names`, `programs_detected_at`). Sans elle la fiche affiche "Programs are not available yet", aucune détection ne tourne et le reste de la fiche fonctionne (handover, To do et checklist retombent sur l'ancien bloc `program_scope`, qui n'est plus extrait).

> **À appliquer** : migration [clients_merge.sql](supabase/migrations/clients_merge.sql) (`merged_deal_ids`, `merged_clients`). Sans elle tout tourne comme avant, mais la fusion de fiches répond que la mise à jour de la base n'est pas faite.

> **À appliquer** : migration [clients_billing_link.sql](supabase/migrations/clients_billing_link.sql) (`billing_sheet_rows`, `billing_linked_by`, `billing_linked_at`). Sans elle le match par nom tourne comme avant et le sélecteur s'ouvre, mais l'enregistrement du lien répond que la mise à jour de la base n'est pas faite.

> **À appliquer** : migration [clients_v2_tabs_refresh.sql](supabase/migrations/clients_v2_tabs_refresh.sql) (`coach_brief_edited_at`). Le code tourne sans elle ; tant qu'elle n'est pas passée, un coach brief retouché à la main peut être régénéré par le refresh.
>
> **À appliquer** : migration [clients_next_billing.sql](supabase/migrations/clients_next_billing.sql) (`next_billing_date`, `next_billing_set_by`, `next_billing_set_at`). Sans elle, Next billing n'est pas éditable dans Key dates (la route répond que la mise à jour de la base n'est pas faite).
>
> **À appliquer** : migration [clients_slack_channels.sql](supabase/migrations/clients_slack_channels.sql) (`slack_channels`, `declined_slack_channel_ids`). Sans elle, le refresh lit les canaux trouvés où l'app est membre sans les relier, le header n'affiche pas de canal et le sélecteur s'ouvre mais refuse l'enregistrement.
>
> **À appliquer AVANT de déployer** : migration [clients_tier.sql](supabase/migrations/clients_tier.sql) (`tier`, `tier_set_by`, `tier_set_at`). La liste `/clients` tourne sans elle (colonne vide, sauvegarde refusée avec un message explicite), mais `search_clients` / `get_client` lisent `tier` sans repli : sans la migration, CoachelloAI et les agents ne peuvent plus lire les fiches clients.

### Watch List (`/watchlist`)
Deux onglets :
- **Accounts** : pilotage des comptes cibles par sales rep. Liste des comptes (table `scope_companies`) groupée par rep dans une strip latérale, table principale (secteur / plateforme de coaching / owner).
  - **Page détail (`/watchlist/[id]`)** : briefs générés à la demande, cachés dans `watchlist_company_briefs` (kind `ae_analysis` | `news`).
    - **AE Analysis** : synthèse Claude croisant HubSpot recap + news LinkedIn. Deux modes : *Analysis only* (qui contacter + pourquoi) et *Analysis + messages* (ouvre un popup pour cocher les contacts HubSpot du compte ciblés ; l'IA ne rédige un message d'ouverture que pour les prospects cochés, ou les choisit elle-même si on laisse "Let AI choose"). En mode *+ messages*, on scrape aussi le LinkedIn des prospects ciblés (profil + posts perso, Bright Data, best-effort via [lib/watchlist/fetch-prospect-linkedin.ts](lib/watchlist/fetch-prospect-linkedin.ts)) : affiché dans une **card LinkedIn** (posts perso + posts entreprise) et injecté dans le prompt pour personnaliser chaque opening message sur un fait réel du prospect.
    - **News** : posts LinkedIn récents (Bright Data dataset) + veille marché (SERP Google News, signaux catégorisés et synthétisés par Claude).
    - **Verify roles** : bouton sur la card "HubSpot contacts" qui vérifie via Apollo (match sans reveal, 0 crédit) le poste de chaque contact et détecte ceux qui ont changé d'entreprise. Ouvre une modale de revue : MAJ des postes (pré-cochés) et/ou remplacement complet de la company associée sur HubSpot (nouvelle company en primary, anciennes associations retirées) - opt-in. Rien n'est écrit sans confirmation. Inspiré de l'étape Refresh d'orgchart.
  - Notes libres, modal Gmail pour voir les threads.
- **Lists** (`/watchlist?tab=lists`) : builder de listes de prospects (recherche HubSpot par filtres, import CSV), sauvegarde en listes nommées (`enrichment_lists`), option « Push to HubSpot » (création de contacts, dédup par email). C'est ici que Mass Prospection envoie créer ses listes (`/lists` redirige vers cet onglet).

### Marketing (`/marketing`)
Hub marketing avec onglets :
- **Overview** : KPIs GA4 (sessions, users, durée, traffic, sources, devices, pays), funnel leads, SEO (Search Console), WordPress
- **Articles** : liste articles WordPress avec stats GA4 et score SEO technique (/20)
- **SEO** : audits keywords (clicks, impressions, CTR, position), détection cannibalisation, tendances
- **Content Factory** : recommandations de sujets articles (IA), génération de drafts FR/EN avec format WordPress
- **`/marketing/leads`** : leads entrants (Slack `#1a-new-incoming-leads`), filtres pending/validated/rejected, validation manuelle, analyse IA, matching HubSpot, snapshots deals, time-to-close
- **`/marketing/linkedin`** : monitoring concurrents LinkedIn (ajout/suppression, scrap posts via Bright Data, analyse thématique/tonalité/CTA)

### Sales Coach (`/sales-coach`) — bêta
Debriefs automatiques des meetings Claap. Liste filtrable par owner/deal/date/**company**, vue détail.
- **Filtre Company** (2026-11-30) : liste déroulante des comptes des meetings visibles (même filtres, sauf Company), avec le nombre de meetings ; compte d'un meeting = société de la carte rattachée (`deal_snapshot.company`, HubSpot fait foi), sinon la société trouvée par le domaine (`company_snapshot`). Filtre côté serveur (`/api/sales-coach/list?company=<id>`, donc les meetings anciens au-delà des 200 derniers sont trouvés), lien direct `/sales-coach?company=<id>`. Filtre actif = liste rose + bandeau "Filtered view". La recherche texte cherche aussi le nom du compte, et la liste affiche le nom HubSpot du compte au lieu du domaine de l'email.
- ⚠ **Meeting externe sans carte : qui reçoit quoi** (décision du 2026-11-30, "ne pas embêter les commerciaux", [lib/sales-coach/no-deal.ts](lib/sales-coach/no-deal.ts)). Avant : DM immédiat "Claap meeting with no HubSpot deal" à tous les Coachello du meeting + Arthur, pour tout meeting externe sans carte (25 en 60 jours, surtout des partenaires, le cabinet comptable, Gartner, une enquête Banque de France, une formation suivie par l'équipe). Désormais :
  0. rappel de la règle du 30/11 : la carte est créée par le commercial **au moment où il prend le R1** (Prospection › R1 scheduled, contact + `r1_date`), pas après. Une carte absente à la fin d'un meeting de vente est un oubli ;
  1. le webhook ne dit **rien** ; la ligne passe en `awaiting_manual_deal` et une vérification est programmée **30 min plus tard** (`no_deal_check`), seulement le temps que l'index de recherche et les associations HubSpot rattrapent une carte toute neuve. Re-analyze n'envoie plus de DM non plus (la personne est dans la fiche) ;
  2. à l'échéance ([sales-coach-no-deal-scheduled](netlify/functions/sales-coach-no-deal-scheduled.mts) toutes les 15 min → [background](netlify/functions/sales-coach-no-deal-background.mts)), HubSpot est **revérifié** (rapprochement exact : annonce, lead, contact, r1_date, meeting précédent ; pas l'ancien résolveur par supposition, déjà passé au webhook, qui pourrait accrocher un meeting partenaire à une carte) : carte trouvée = rattachement + analyse, sans message de ce circuit (récap et debrief partent comme d'habitude) ;
  3. le bot de #1y-new-meetings a **déjà posté un rappel** "pas de carte" pour un des participants (`proposed / awaiting_info / failed` avec `bot_message_ts`) : silence, pas de doublon ;
  4. un **juge (Sonnet 5.5)** lit le transcript et dit d'abord **qui vend à qui** : seul un meeting où **Coachello vend** à une organisation **pas encore cliente**, classé **avec certitude**, donne **un DM aux commerciaux présents** (rôle sales, sinon la personne qui a enregistré ; jamais Arthur en copie) : deux lignes : "No HubSpot card found for "<meeting>" (<date>) with <contact> (<société>). Create it now in HubSpot (Prospection › R1 scheduled), or link it in CoachelloHQ" (lien vers la fiche du meeting). Une carte créée ainsi est retrouvée par le contact ou par la `r1_date` (rapprochements sûrs) : passage en Scoping et score par le parcours habituel de la carte, selon les réglages de la bascule (le DM ne le promet pas). Partenaire (cabinet, organisme de formation, revendeur, même s'il écoute toute l'offre), client, coach/candidat, fournisseur (Coachello acheteur), investisseur, événement, doute, transcript illisible, erreur : **silence** ;
  5. après un DM, revérification **exacte, sans IA**, toutes les heures pendant 7 jours : dès que la carte existe avec ce contact (ou une r1_date qui colle), la ligne est rattachée et le debrief part ;
  6. **balayage quotidien** (2026-12-04, [sales-coach-meeting-sweep-scheduled](netlify/functions/sales-coach-meeting-sweep-scheduled.mts) à 05:00 UTC → background, kind `sweep`, `sweepAwaitingMeetings`) : tous les meetings en `awaiting_manual_deal` des **30 derniers jours** sont revérifiés en exact, sans IA ni message. Avant, une carte créée après le meeting ne récupérait jamais son meeting (BackerSkeie : meeting du 19/11, carte du 23/11 ; Russell Stover : 06/11, carte du 09/11). Carte trouvée : rattachement et analyse ; récap et debrief si le meeting a **moins de 7 jours**, sinon analyse **silencieuse** (`runSalesCoachAnalysis(..., { silent: true })` : ni Slack ni parcours de la carte, le rescoring régulier reprend le score). `no_deal_check.reason = card_found_by_sweep`, `silent_attach`.
  - **Arthur n'est jamais en copie en mode `on`** : il suit la couverture par le récap du lundi (ci-dessous), pas par un ping par meeting.
  - **Mode** : réglage `sales_coach_no_deal_alerts` (test / on, [lib/hubspot/cutover.ts](lib/hubspot/cutover.ts), clé `guide_defaults.hubspot_cutover`, modifiable sans redéploiement : `scripts/test-switch.mts set sales_coach_no_deal_alerts on`). `on` = DM aux commerciaux (activé le 2026-11-30) ; `test` (défaut, et réglage illisible) = **mode test** : chaque décision, silencieuse ou non, arrive en une ligne dans le DM d'Arthur. Remplace la variable Netlify `SALES_COACH_NO_DEAL_ALERTS` (retirée le 2026-11-30). Échec fermé : migration absente = aucune vérification programmée, donc aucun message. Les anciennes lignes (avant la migration) ne sont jamais reprises.
  - La fiche du meeting (écran "No HubSpot deal found") dit ce qui est parti sur Slack et pourquoi (`noDealCheckSummary`, [no-deal-labels.ts](lib/sales-coach/no-deal-labels.ts)).
  - Mesure du 2026-11-30 ([scripts/test-no-deal.mts](scripts/test-no-deal.mts), aperçu sans effet : `--recent 60`) sur les 25 meetings sans carte des 60 derniers jours : **3 cartes retrouvées** à la revérification (BackerSkeie, Russell Stover, GP Strategies), **20 silences**, **5 DM** (HBS, Foundever, Study Now, et BackerSkeie / Russell Stover si la carte n'avait pas existé), tous de vrais prospects ; décisions identiques sur deux passages. Haiku changeait d'avis sur les cas limites et a classé "prospect" un fournisseur qui démarchait Quentin (Daymaker) : d'où Sonnet, le champ "qui vend" et le garde-fou en code (prospect sans Coachello vendeur = other). Arkema (doute) reste silencieux : un rappel manqué coûte moins qu'un commercial dérangé à tort.
- **Rapprochement meeting → carte** ([lib/sales-coach/deal-match.ts](lib/sales-coach/deal-match.ts)), deux étapes ajoutées le 2026-11-30 avant l'ancien résolveur (domaine, nom, IA) :
  - **r1_date + owner** : carte Prospection dont la `r1_date` (exigée à la création de la carte depuis le 30/11) tombe sur le meeting et dont l'owner y assiste. Une seule carte à **90 min** près = rapprochement **sûr** (`r1_date`, la carte peut passer en Scoping sans confirmation si les autres conditions du rapprochement sûr tiennent) ; plusieurs à la même heure, ou une r1_date **sans heure** le même jour = **à confirmer** (`r1_date_day`). Une carte avec une heure qui ne colle pas n'est jamais prise (sinon un meeting partenaire l'après-midi accrocherait le R1 du matin).
  - **meeting précédent** : un participant externe était déjà dans un meeting Claap rattaché à une carte encore ouverte (cas typique : 2e meeting avec quelqu'un qui n'est pas un contact associé à la carte) : **à confirmer** (`meeting_history`). À défaut de carte de vente ouverte (2026-12-04) : si ce meeting précédent était un meeting **client** rattaché à sa carte cliente (gagnée ou pipeline Customer Success), même carte (`meeting_history`, `detail.client`). Cas CRFEG : démo du 01/12 à une cliente restée sans carte alors que le meeting du 19/11 avec la même personne était sur la carte CRFEG Closed won (ni le contact ni la société n'y sont associés dans HubSpot).
  - **Jamais de carte Closed lost** (2026-12-04, `pickBestDealId` de [lib/hubspot.ts](lib/hubspot.ts)) : l'ancien résolveur (contact, domaine, nom, IA) ne rend plus une carte perdue ; un meeting après une perte est une nouvelle opportunité, il passe par la vérification "sans carte" (et le DM "create the card" si c'est une vente). Avant, la démo CMA CGM du 03/12 partait sur la carte perdue de 2023 : analyse sur un vieux contexte et aucune alerte. Une carte gagnée reste possible (meeting client).
- **Récap du lundi "Weekly meeting coverage"** (2026-12-04, [lib/sales-coach/coverage.ts](lib/sales-coach/coverage.ts), DM Slack à Arthur chaque lundi 07:00 UTC, [meeting-coverage-scheduled](netlify/functions/meeting-coverage-scheduled.mts) → [background](netlify/functions/meeting-coverage-background.mts)) : (1) meetings Claap des 30 derniers jours **sans carte**, avec la décision de la vérification (vente prospect et commerciaux prévenus, pas certain, pas jugé ; partenaires, clients et fournisseurs comptés à part) ; (2) meetings des 30 derniers jours sur une carte **perdue avant le meeting** (état HubSpot actuel, une journée de marge ; sans date de clôture = signalé), avec la carte ouverte de la même société s'il y en a une (doublon : la carte doit avancer, pas être recréée) ; (3) cartes Prospection dont le **R1 est passé** (7 jours, 2 h de marge) sans meeting Claap rattaché depuis ; (4) **analyses à relancer** des 7 derniers jours (erreur, bloquée plus d'1 h, incomplète, meeting de vente sans transcription). Une source illisible est écrite en bas du message (jamais une liste vide silencieuse). Aperçu sans envoi : [scripts/test-meeting-coverage.mts](scripts/test-meeting-coverage.mts) (`--json` pour les données). Même lecture pour l'outil `get_meeting_coverage`.
  - Avec la carte créée à la prise de rendez-vous (contact + r1_date), un meeting sans carte ne devrait plus être qu'un oubli, un meeting qui n'est pas une vente, ou un participant inconnu de HubSpot, y compris au 1er meeting. À partir du 2e, l'étape "meeting précédent" retrouve la carte même si le contact n'y est pas associé.

> Migration [sales_coach_no_deal.sql](supabase/migrations/sales_coach_no_deal.sql) appliquée le 2026-11-30 (`sales_coach_analyses.no_deal_check`, `deal_score_change`, index company / deal). Sans elle : **aucune alerte "pas de carte" ne part** (échec fermé, la ligne reste visible dans le Sales Coach), et la vue "Meetings on this account" n'a pas le score avant → après des nouveaux meetings. L'envoi aux commerciaux dépend du réglage `sales_coach_no_deal_alerts` (sinon tout arrive dans le DM d'Arthur).
- Analyse Claude : score global, scoring multi-dimensions, talk-ratio interne/externe
- ⚠ **Qualité des analyses (refonte du 2026-12-04)**. Relecture de 9 analyses (une par commercial et type, 20/11 → 04/12) contre leur transcript : 3 erreurs graves, 6 mineures, aucune propre (partenaire GP Strategies pris pour Coachello chez Safran, faits d'un meeting de juin servis comme dits dans le call CMA CGM, temps de parole inventé 4 fois sur 4 et toujours en faveur du commercial, faiblesse fausse chez Maison Thiriet, chiffres inventés dans les recommandations, années fausses). 20 analyses prospect sur 48 de novembre n'avaient aucune faiblesse (sortie coupée à 8000 tokens, jamais détectée). Corrections :
  - **Sonnet 5.5** par défaut pour l'analyse et le récap (`DEFAULT_ANALYZE_MODEL`, `DEFAULT_RECAP_MODEL` ; surchargeables par `model_preferences.sales_coach` / `meeting_recap`). Environ +9 $ par mois sur ~200 appels. Sonnet 5.5 refuse le `tool_choice` forcé : les outils sont en **`strict: true`** (sortie conforme garantie par l'API ; sans strict, il rendait les sous-objets en texte `<parameter name="score">`), et le schéma prospect est en **listes à clé** (`axes: [{ axis: "opening", ... }]`, `meddic: [{ dimension, ... }]`, `bosche.dimensions`) car le schéma à objets nommés dépassait la taille de grammaire acceptée ("compiled grammar is too large"). `analysisFromToolInput` ([lib/guides/sales-coach.ts](lib/guides/sales-coach.ts)) remet la forme nommée stockée en base : rien ne change pour l'interface ni pour les analyses existantes.
  - **Bloc "Faits du meeting"** dans les prompts coaching et récap ([lib/sales-coach/meeting-context.ts](lib/sales-coach/meeting-context.ts)) : date avec jour de la semaine et année (heure de Paris), Coachello présents (qui a enregistré), externes invités avec leur domaine, **externe d'une autre société que celle du deal** signalé (partenaire, cabinet), qui a vraiment parlé et combien, qui mène le call côté Coachello (évalué même s'il n'a pas enregistré : 4 cas sur 9 dans la relecture), **temps de parole mesuré** et prises de parole Coachello de 2 min ou plus. Le contexte HubSpot et les meetings précédents sont encadrés "CONTEXTE CONNU AVANT CE MEETING, rien n'a été dit pendant le call" ; le récap ne reçoit plus que le titre des meetings précédents (plus leur résumé).
  - **Temps de parole calculé sur la transcription texte** (`computeTalkRatioFromText`, [lib/sales-coach/talk-ratio.ts](lib/sales-coach/talk-ratio.ts)) : le JSON structuré de Claap n'était jamais servi, `talk_ratio` restait vide sur toutes les analyses. Durée d'une ligne = écart avec la suivante, plafonné par le nombre de mots (un silence ne compte pas) ; "01:06:27" = 1 h 06 (avant : lu 1 min 06) ; qui est Coachello = même règle que les faits HubSpot (`speakerSide`). Rangé dans `talk_ratio` (barre de la Synthèse, part "Unidentified" en gris, monologues de 2 min et plus).
  - **Citations vérifiées en code** ([lib/sales-coach/analysis-check.ts](lib/sales-coach/analysis-check.ts)) : `evidence` (axes, MEDDIC) gardée seulement si elle est dans une prise de parole (mots identiques et dans l'ordre ; ponctuation et "um/euh" ignorés), sinon effacée ; moment clé gardé seulement avec une citation exacte, **horodaté par le code** sur la prise de parole qui la contient ; type de moment hors liste ramené à "pivot". Avant : 13 citations sur 47 exactes ; sur 4 meetings rejoués avec la refonte : 40 sur 41 evidence et 23 sur 24 moments.
  - **Sortie incomplète refusée** : `stop_reason = max_tokens` détecté (16 000 tokens pour le coaching), forces, faiblesses, priorités et moments clés obligatoires (`isProspectAnalysisShapeValid`, `isClientAnalysisShapeValid`), pas d'appel d'outil = nouvel essai ; 3 essais puis `error` (relançable, listée dans le récap du lundi). Récap : sortie coupée relancée, puces "- " imposées en code.
  - **Prompts** : règles communes `ATTRIBUTION_RULES` (évaluer celui qui mène le call, un partenaire n'est pas Coachello, rien prêté à quelqu'un qui n'a pas parlé, ce que le prospect dit spontanément n'est pas de la discovery du commercial, aucun chiffre hors transcription y compris dans les recommandations, dates relatives calculées depuis la date du meeting ou reprises telles quelles, citations mot pour mot ou vides).
  - **Meeting sans carte d'un compte client** : audience `client` si la société HubSpot du domaine est cliente (`resolveAudience(snapshot, lifecycle)`), au lieu d'une grille MEDDIC sur un paramétrage de programme (SF Group / Vinci).
  - Banc : [scripts/test-analysis-check.mts](scripts/test-analysis-check.mts) (sans réseau).
- Actions : analyser un meeting passé, draft d'email de suivi, renvoi alerte Slack, résoudre le deal, réanalyser, backfill, recover-stuck (admin)
- Webhook Claap déclenche l'analyse en arrière-plan (Netlify Function)
- **Score du deal en tête du récap** (DM `RÉCAP MEETING`, [lib/sales-coach/meeting-recap.ts](lib/sales-coach/meeting-recap.ts), `formatDealScoreBlock`, prospects seulement, 2026-11-30) : sous le titre, `Score du deal : 40/100 · Opportunity medium (36 → 40)`, une ligne par lettre BANT (pastille verte >= 75 % de la lettre, jaune >= 25 %, rouge sinon ; points ; la ligne `bant_notes` de l'IA, sinon l'état des critères), puis `Pour passer en High (60) : date de décision confirmée (+25)`. Le score est celui **de ce call** (`fresh`, passé par `run-analysis` à `sendMeetingRecapSlack`), pas la ligne `deal_scores` : si le rattachement attend une confirmation, il est présenté comme "Score proposé : appliqué après ta confirmation du deal". Le delta n'apparaît que si le score d'avant est déjà BANT. Libellés FR / EN selon la langue du meeting, lettres et bandes en anglais. Pas de score calculé = pas de bloc. Le debrief coaching garde sa note d'appel /10.
- **Langue de sortie** ([lib/sales-coach/language.ts](lib/sales-coach/language.ts)) : décidée une seule fois en code sur le transcript (FR si le français domine, EN sinon, y compris pour un meeting en espagnol), imposée à l'analyse ET au recap, puis vérifiée sur la sortie. Une sortie dans une autre langue est régénérée (3 tentatives), puis l'analyse passe en `error` plutôt que de partir sur Slack dans la mauvaise langue. Les labels des DM Slack suivent la même langue. Avant (mesuré le 01/10/2026) : 44 analyses et 12 recaps sur 188 n'étaient pas dans la langue du meeting.
- **Changer le deal d'un meeting (2026-10-15)** : bouton **Change deal** dans le bandeau du deal de la fiche (aussi sur les bandeaux "deal not found"), et **Link a deal** quand l'analyse a tourné sans deal. Même sélecteur que l'écran "No HubSpot deal found" (autocomplete par nom, [deal-picker.tsx](app/sales-coach/_components/deal-picker.tsx), deal actuel affiché "Current" et non sélectionnable). La route [change-deal](app/api/sales-coach/[id]/change-deal/route.ts) rattache le deal **et relance l'analyse** en un seul appel : tout le debrief dépend du deal (prospect ou client, historique HubSpot, analyses précédentes du deal). `user_id` repart du recorder (puis run-analysis le réattribue à l'owner du nouveau deal s'il a un compte), le debrief et le recap Slack repartent corrigés. Rien n'est modifié si HubSpot ou le transcript Claap sont illisibles. **Qui peut** ([lib/sales-coach/access.ts](lib/sales-coach/access.ts), aussi appliqué à Re-analyze) : admin, propriétaire de la ligne, recorder Claap ou participant Coachello du meeting. Avant, seul le propriétaire pouvait relancer, or `user_id` suit l'owner du deal : un meeting rattaché au mauvais deal passait à l'owner de ce deal et celui qui l'avait tenu ne pouvait plus rien corriger. Cas d'origine : "Présentation coachello & CNES" de Mehdi, rattaché par le matching IA (étape 4) au deal "ESA" de Baptiste (Environmental Science Associates, lu comme l'agence spatiale européenne ; les deals CNES sont closed lost, donc absents des candidats).
- **Meetings internes** ([lib/sales-coach/internal-meeting.ts](lib/sales-coach/internal-meeting.ts)) : Claap classe "external" des meetings 100 % Coachello (ex. "Product-sales sync", 8 participants @coachello.io). Quand aucun externe n'est confirmé présent dans l'invite, un juge Claude lit le transcript et ne répond "internal" que s'il en est certain ; le meeting est alors ignoré comme un interne Claap (aucune ligne, aucune alerte "Claap meeting with no HubSpot deal", aucune analyse), même si un deal a été résolu. Il reste analysable depuis la modale "Analyze a past meeting". Le flag `attended` de Claap n'est pas fiable (des externes "absents" parlent) et n'est jamais une preuve ; un transcript de moins de 1000 caractères n'est jamais classé interne.

### Scoring (`/scoring`), Search (`/search`), Knowledge (`/knowledge`), Slack (`/slack`), Health (`/health`)
Placeholders « Coming Soon ». Réservés pour fonctionnalités à venir. (`/sequences` et `/followup` redirigent vers Prospecting.)

### Pokedex (`/pokedex`)
Répertoire interne Coachello : grille de cartes vers les outils de la plateforme (Mail Agent, CoachelloHQ, Onboarding Checklist, Super Admin, Ticket Mafia) avec descriptions et liens externes.

### The Coachello Pot (`/pot`) - pot d'équipe 2026 (2026-10-30)
Page **hors navigation** (lien direct, login CoachelloHQ requis ; ni sidebar ni pastille CoachelloAI, comme `/pokedex`), reprise de la maquette d'Arthur : chaque palier de 50k de CA 2026 franchi met de l'argent dans un pot d'équipe, annoncé dans **#office-life**. Pas de saisie manuelle : le chiffre vient du classeur revenue.

- **Règles** ([lib/team-pot/config.ts](lib/team-pot/config.ts)) : +1 000 € par palier de 50k de 2,2M à 2,7M, +2 000 € de 2,75M à 3,0M (pot max 23 000 € hors bonus). Une facture **AI** (colonne Type = "AI" de l'onglet Factures) compte **1,5x** sa part du pot : bonus = 0,5 x montant x 1 000/50k dans la zone 2,15M-2,7M (x 2 000/50k dans 2,7M-3,0M, rien au-delà). **PMI n'a pas droit au bonus** (`POT_AI_BONUS_EXCLUDED`, décision du 2026-11-03) : ses factures comptent dans le total et les paliers, sans 1,5x ni badge AI.
- ⚠ **Conventions** :
  - Chiffre suivi = facturé 2026 **New + Renew** de l'onglet **Factures** (même total que "Revenue par Trimestre" et le dashboard), mais **seules les factures datées du 30/10 au 31/12/2026** font bouger le pot. Point de départ **figé** à 2 160 184 € (facturé 2026 daté avant le 30/10, mesuré le 2026-10-30) : une facture antérieure saisie en retard ne compte pas, le "2026 revenue" de la page peut donc s'écarter du facturé courant du sheet.
  - Un palier atteint est **figé** en base à sa première détection (`team_pot_milestones`), avec la facture qui l'a franchi : jamais retiré, même si une correction fait redescendre le total. Le bonus AI suit le classeur (une facture AI supprimée retire son bonus).
  - Owner affiché : AE pour un New, AM pour un Renew. Le classeur ne distingue pas l'expansion (types New / Renewal).
- **Synchro** ([lib/team-pot/sync.ts](lib/team-pot/sync.ts)) : cron horaire 8h-20h Paris. Relit l'onglet Factures, fige les paliers, écrit le snapshot du jour (lu par la page et `get_team_pot`). Classeur illisible : rien n'est écrit, la page garde le dernier état avec sa date et affiche un avertissement au-delà de 26h sans synchro.
- **Slack** ([lib/team-pot/slack.ts](lib/team-pot/slack.ts), templates sans LLM) : un message quand des paliers sont franchis (groupés, avec le bonus AI de la facture qui les franchit) ; **récap le mercredi dès 11h** (depuis le récap précédent : CA, pot, factures de la semaine, prochain palier, rythme pour 2,7M) ou "Guys, let's wake up" si rien n'a bougé ; **clôture le 31/12 à 20h**. Après le 31/12 23h59 : plus aucun calcul ni message, la page reste figée. Idempotence : clé réservée dans `team_pot_messages` avant l'envoi, libérée si Slack échoue (retentée au passage suivant). Envoi **direct dans #office-life** (`C05FKK24563`, canal privé, le bot y est membre) ; `TEAM_POT_SLACK_MODE=test` détourne les messages en DM vers Arthur. Les clés sont préfixées par le mode : revenir en prod annonce d'un coup les paliers que #office-life n'a pas encore vus.
- **Page** ([app/pot/](app/pot/)) : CSS de la maquette en module ([pot.module.css](app/pot/pot.module.css)), confettis et toast "since your last visit" (localStorage). Admin : `POST /api/team-pot/sync` relance une synchro, `{ "weekly": true }` force le récap (posté dans #office-life hors mode test).

> **Migration** [team_pot.sql](supabase/migrations/team_pot.sql) (`team_pot_milestones`, `team_pot_snapshots`, `team_pot_messages`). Appliquée le 2026-10-30. Sans elle la page affiche une erreur explicite et la synchro échoue sans rien envoyer. Le bot CoachelloHQ doit rester membre de #office-life (canal privé, sinon `not_in_channel`). En janvier : supprimer `netlify/functions/team-pot-sync-scheduled.mts` (il ne fait plus rien après le 31/12).

### Settings (`/settings`)
- Statut des intégrations (Claude, Gmail, Google Calendar, HubSpot, Slack, GA4, Search Console, Drive)
- Connexion Gmail / Calendar / Drive / GA4 / GSC via OAuth Google
- Préférences de modèle IA personnelles par fonctionnalité (override du défaut global)
- Éditeurs de guides : bot, prospection, briefing
- Gestion de la clé API Claude personnelle
- Carte **Claude (MCP)** : jetons personnels du serveur MCP (création avec la commande Claude Code prête à copier, liste, révocation), cf. section Serveur MCP

### Prompt (`/prompt`)
Éditeur du prompt système (« user instructions ») envoyé à Claude lors des chats. Bouton « Charger le prompt par défaut ».

### Mon dashboard (`/dashboard`) — page d'accueil
**C'est là qu'on arrive par défaut**, accessible à tous. `/` ne rend rien : elle redirige vers `/dashboard` ([app/page.tsx](app/page.tsx)), et reste la porte d'entrée unique (redirection post-connexion Clerk, signets, `redirect("/")` des pages admin refusées à un non-admin) pour n'avoir qu'un endroit à changer si l'accueil bouge. Le chat, qui occupait `/`, vit sur [`/chat`](app/chat/page.tsx) ; un vieux lien `/?q=<question>` est réacheminé vers `/chat` avec sa question intacte.

Un seul écran, **trois couches qui se cumulent** selon le profil (un Head of Sales est les trois à la fois) :
- **Tout le monde** : bonjour, et le *pouls de l'entreprise* (facturé vs objectif du trimestre en cours + cumul annuel, via [app/api/company/pulse/route.ts](app/api/company/pulse/route.ts), agrégé et sans ventilation par personne).
- **Qui porte un rôle** (`users.sales_roles`) : *Mon New* pour un AE, *Mon Renew* pour un AM, *Mon Renew (CSM)* pour un CSM — année + trimestre en cours, un message de rythme calé sur l'avancement du trimestre, puis le détail par compte directement dans la carte (voir ci-dessous). Puis *My activity* (meetings, appels, taux de conversation, emails, deals gagnés).
- **Target par compte** (depuis le 2026-10-26, affiché par défaut depuis le 2026-10-29) : sous les chiffres de chaque bloc de revenu, le détail par compte s'affiche **sans clic** à la place de l'ancien « Top accounts », sur le trimestre en cours par défaut (Year / Q1..Q4 cliquables, liste repliée au-delà de 8 comptes, pastille « 2 accounts behind » à côté du rythme pour le Renew). Même composant que la modale « by account → » des cards revenu d'AE Activity ([target-detail.tsx](app/admin/ae-activity/_components/target-detail.tsx) : `TargetDetailPanel` en mode `compact` dans le dashboard, `TargetDetailModal` dans AE Activity). Par année ou trimestre : target, facturé, reste à facturer et statut (*Missed* pour un trimestre passé, *Behind* pour la période en cours, *Upcoming*, *Reached*, *No target*), les plus en retard d'abord, avec le target actualisé du Sheet et les factures saisies au nom d'un autre owner. Calcul : [lib/ae-activity/account-targets.ts](lib/ae-activity/account-targets.ts), stocké dans le snapshot (`RevenueStream.byAccount`) pour que le détail et le total au-dessus viennent du même refresh. ⚠ Conventions : les targets par compte sont des targets **Renew** (onglet *Targets*, owner = colonne AM pour le Renew, CSM pour le Renew CSM) ; le **New n'a d'objectif que par rep**, son détail ne liste que les comptes facturés. Le facturé par compte vient de l'onglet *Factures* avec **les filtres exacts des formules des onglets Suivi** (owner du rôle sur la facture, 2026, trimestre, statut) : la somme des comptes redonne au centime le target et le facturé du rep (vérifié sur tous les reps le 2026-10-26, contrôle rejoué par `scripts/check-revenue-sheet.ts`). Une facture au nom d'un autre owner que celui du target (ex. GORGIAS : target Leon, factures Magdalena) reste chez son owner, comme dans le Sheet, et est signalée sur la ligne du target. Le reste à facturer est compté **compte par compte** : un dépassement sur un compte ne compense pas un retard sur un autre. Les snapshots antérieurs n'ont pas ce détail, il apparaît au refresh suivant.
- **Incentive** (depuis le 2026-10-29, Mehdi et Julie) : bloc *My incentive* sous les blocs de revenu, affiché seulement si l'utilisateur a un barème. Deux formes, selon `period` du barème :
  - **par trimestre** (Mehdi) : prime cumulée de l'année, prime du trimestre en cours et ce qu'il reste à facturer pour franchir le prochain cap, un trimestre par ligne (quota, facturé, atteinte, prime) ;
  - **sur l'année** (Julie) : la prime calculée **deux fois, côte à côte**, sur le **target actualisé** et sur le **target initial** (aucun des deux n'est désigné comme le seul qui paie), chacune avec son atteinte et le facturé manquant pour le palier suivant, puis l'échelle des paliers avec le facturé nécessaire sur chaque target.

  Dans les deux cas, « How it's computed » déroule le barème. **Barèmes en code**, provisoirement, dans [lib/incentives/plans.ts](lib/incentives/plans.ts) (une entrée par rep, par email et année) : c'est là qu'on écrit les formules. Ce sont des données pures (`formula` : `tiered` = taux par tranche, plancher, règle du 100 % ; `steps` = montant fixe par palier), au format qu'on stockera en base quand des formules communes à toute l'équipe et une page d'administration arriveront : seule `findIncentivePlan` changera. Moteurs : [lib/incentives/tiered.ts](lib/incentives/tiered.ts) et [lib/incentives/steps.ts](lib/incentives/steps.ts), résumé trimestriel ou annuel : [lib/incentives/summary.ts](lib/incentives/summary.ts). **Calcul à la lecture** dans `buildMeDashboard` ([lib/dashboard/me.ts](lib/dashboard/me.ts)), jamais stocké : un barème modifié s'applique au déploiement, sans refresh. **Confidentialité** : renvoyée uniquement par `/api/me/dashboard` (soi) et `/api/admin/user-dashboard` (« Voir comme », admin), jamais dans le pouls, la vue d'équipe, AE Activity ni le chat. ⚠ Conventions, reprises du Sheet « Modèle incentive Mehdi 2026 » :
  - **Quota = target trimestriel, facturé = facturé trimestriel du flux du barème** (New pour Mehdi), lus dans le snapshot : les mêmes chiffres que le bloc *My New* au-dessus (onglets Suivi New / Factures du Sheet revenue). Un trimestre sans target ou sans facturé dans le Sheet affiche une erreur, jamais une prime à 0.
  - Barème par tranches d'atteinte : 0-50 % à 7,5 % × 0,6, 50-100 % à 7,5 %, 100-120 % × 1,05, 120-150 % × 1,1, 150-200 % × 1,2. **À 100 % ou plus, tout jusqu'à 100 % est payé à 7,5 % plein** (le 0,6 saute : saut de ~1 500 € entre 99,99 % et 100 % sur un quota de 100k). **Rien au-delà de 200 %.**
  - **Plancher 30 %** : sous 30 % d'atteinte du trimestre, prime nulle. C'est la note du Sheet ; sa formule l'oubliait (son exemple Q1 à 25 % payait 1 125 €). Validé par Arthur le 2026-10-29.
  - **Paliers contigus** : le Sheet écrit 50 % puis 50,01 %, on enchaîne 50 % → 100 %. Écart avec le Sheet < 1 € par trimestre (Q2 à 87,38 % : 5 053,50 € ici, 5 052,75 € dans le Sheet).
  - **Pas de pondération inbound à 80 %** (onglet « Revenue Mehdi » du Sheet, vide) : le New facturé compte à 100 %.

  ⚠ Conventions du barème de Julie (CSM, « Pipe Target (6K) » transmis par Arthur le 2026-10-29) :
  - **Base = Renew CSM de l'année** (onglet *Suivi CSM*) : facturé = *Renew Facturé 2026*, target initial = *Target Renew*, target actualisé = *Target actu*. Le target actualisé n'existe qu'à l'année dans le Sheet, d'où une prime annuelle.
  - **Montant fixe au palier atteint, sans interpolation** : 80 % = 3 000 €, 90 % = 4 000 €, 100 % = 6 000 €, 110 % = 7 000 €, 120 % = 8 000 €, 130 % = 9 000 €, 140 % = 10 000 €, 150 % = 12 000 €. Rien sous 80 %, plafond à 150 %.
  - Au 2026-10-29 : facturé 753 260 € ; sur l'actualisé (856 750 €) 87,9 % → 3 000 €, 17 815 € à facturer pour 90 % ; sur l'initial (1 451 150 €) 51,9 % → 0 €, 407 660 € pour 80 %.
  - **Target actualisé par rep** : lu par [revenue-sheet.ts](lib/ae-activity/revenue-sheet.ts) (`RevenueStream.revisedTarget`, colonne *Obj Actualisé* en New, *Target actu* en Renew et CSM ; 0 ou vide = `null`) et stocké dans le snapshot. Un snapshot calculé avant le 2026-10-29 ne l'a pas : la colonne actualisée affiche « available after the next data refresh » (jamais 0) jusqu'au refresh suivant (cron de 6h UTC ou bouton d'AE Activity).
- **Pas de reco de coaching** : le bloc « Coaching recommendation » et l'appel Claude qui le générait ont été retirés. [lib/ae-activity/coaching.ts](lib/ae-activity/coaching.ts) ne calcule plus que la **note Claap mensuelle** et le nombre de meetings analysés, sans aucun appel LLM. La note Claap reste une métrique de pilotage : elle est affichée dans AE Activity, pas sur le dashboard du rep.
- **Admin** : la vue globale de l'équipe — facturé et objectif de l'année, **pipeline ouvert en euros**, New et Renew, deals gagnés/perdus, facturé vs objectif **par trimestre** et **par sales** ([lib/dashboard/global-overview.ts](lib/dashboard/global-overview.ts), route [app/api/admin/overview/route.ts](app/api/admin/overview/route.ts)).
- **Aucun pipeline de données propre** : tout relit le snapshot `ae_activity_snapshots` déjà calculé. Seul le pipeline ouvert fait une requête HubSpot dédiée.
- **Fraîcheur (stale-while-revalidate)** : un snapshot rep, ce sont plusieurs milliers de records HubSpot paginés, soit ~1 min de calcul, donc bien plus que le timeout d'une route. Le vrai temps réel est hors de portée et n'est pas recherché. À la place : cron **quotidien** (6h UTC) comme filet pour qui ne se connecte pas et pour la vue manager, qui ne déclenche aucun recalcul de son côté, et si le snapshot de l'utilisateur dépasse **3 h**, l'ouverture du dashboard déclenche le recalcul **de son seul rep** en tâche de fond ([app/api/me/dashboard/refresh/route.ts](app/api/me/dashboard/refresh/route.ts) → `runAeActivityRefresh({ ownerIds })`). La page s'affiche immédiatement avec le cache, indique « Refreshing now… », puis repolle jusqu'à ce que `refreshed_at` bouge (abandon au bout de ~3 min). La garde des 3 h est côté serveur : sans elle, chaque rechargement de page relancerait un fetch HubSpot complet.
- ⚠ Convention de somme : le **total entreprise = New + Renew (AM)**. Le flux CSM porte le *même* revenu que le Renew vu côté delivery — l'additionner le compterait deux fois. C'est la convention du Sheet lui-même (1 644 363 € = 780 752 € de New + 863 611 € de Renew).
- **Boîte à idées** ([app/dashboard/_components/idea-box.tsx](app/dashboard/_components/idea-box.tsx)) : en tête de page, une ligne repliée « Got an idea for CoachelloHQ? » qui se déplie en champ libre. Repliée par défaut à dessein — elle s'adresse à tout le monde tous les jours alors qu'on y écrit une fois par mois, un formulaire déployé en permanence repousserait les chiffres sous la ligne de flottaison. Écrit dans `ideas` ([app/api/ideas/route.ts](app/api/ideas/route.ts)), relu par les admins dans `/admin/ideas`. L'auteur est toujours enregistré : une idée sans nom ne se creuse pas. Chaque dépôt part aussi en **DM Slack privé** ([lib/ideas/notify.ts](lib/ideas/notify.ts)) — destinataire `IDEAS_NOTIFY_SLACK_USER`, à défaut Arthur. Envoi best-effort : l'idée est déjà en base quand le DM part, un Slack en échec est loggé mais ne fait pas échouer le dépôt.
- **« Voir comme »** : [`/dashboard/demo`](app/dashboard/demo/page.tsx), réservée aux admins, affiche le dashboard **réel** de n'importe quel collaborateur avec ses vrais chiffres, via un sélecteur d'utilisateur ([app/api/admin/user-dashboard/route.ts](app/api/admin/user-dashboard/route.ts)). La construction du dashboard est partagée avec `/api/me/dashboard` ([lib/dashboard/me.ts](lib/dashboard/me.ts)) et les blocs sont importés depuis `/dashboard` : ce qui s'y affiche est littéralement ce que voit la personne, sinon la vue mentirait. Lecture seule.

### Pastille « Any question ? »
[components/ask-widget.tsx](components/ask-widget.tsx), montée dans le layout, donc présente sur toutes les pages sauf le chat lui-même et `/sign-in`. Elle ne répond pas sur place : la question part vers `/chat?q=…` et CoachelloAI l'envoie automatiquement au montage ([app/chat/page.tsx](app/chat/page.tsx) → `ChatWorkspace initialPrompt`). Dupliquer le moteur de conversation dans une popup aurait signifié maintenir deux chats.

### Admin (`/admin`) — réservé aux `users.is_admin = true`
- **Gestion des utilisateurs** : liste des inscrits, assignation des clés API Claude, suivi tokens + coût (mensuel + total), toggle **Sales** et **rôles sales cumulables (AE / AM / CSM)** par utilisateur.
  - Le toggle **Sales** (`users.is_sales`) marque l'appartenance au roster commercial. Défaut `false`.
  - Les **rôles sales** (`users.sales_roles`, valeurs `ae` / `am` / `csm`, cumulables) pilotent le contenu de la page d'accueil personnelle : un AE y voit son New, un AM son Renew, un CSM le Renew delivery. Le Sheet revenue les cumule déjà (le même prénom apparaît comme AE et comme AM), d'où des cases à cocher et non un rôle unique.
  - ⚠ **`is_sales` et `sales_roles` sont indépendants**, volontairement. La **pipeline review Slack part aux seuls porteurs du rôle `ae`** ([lib/deals/pipeline-review-send.ts](lib/deals/pipeline-review-send.ts)) : c'est une revue de deals à vendre, un AM qui ne fait que du renouvellement ou un CSM n'en ont pas l'usage. `sales_roles` porte aussi les objectifs de revenu, donc le dashboard et la ligne dans les vues manager. Le roster des dashboards ([lib/ae-activity/reps.ts](lib/ae-activity/reps.ts)) retient `is_sales = true` **OU** un rôle non vide — un CSM comme Julie a donc ses chiffres sans recevoir le digest.
  - Dans AE Sales Activity, les personnes qui n'ont QUE le rôle CSM sont **séparées des AE** (sélecteur distinct, exclues de l'agrégat « Tous ») : elles ne prospectent pas, leurs zéros d'appels tireraient les moyennes vers le bas, et leur Renew ferait doublon avec celui de l'AM.
- **Modèles IA** : modèle Claude par fonctionnalité, appliqué à tous (clé `model_preferences` dans `guide_defaults`). Features pilotables : chat, briefing, prospection, mass_prospection, deals_score, deals_analyze, deals_email, sales_coach, meeting_recap, clients, marketing, rag_insights, rag_gaps, agents.
- **Guides IA** : guides par défaut (bot, prospection, briefing) + reset.
- **Logs & Usage** (`/admin/logs`, refait le 2026-12-04) : coût estimé des appels Claude par **feature produit** (CoachelloAI, Agents, Clients, Sales Coach, Deals, New meetings #1y, Inbound leads #1a, Prospecting, Signals, Marketing, Watch List, Org chart, Briefing, RAG Insights), dépliable en **appels** (une feature en fait souvent plusieurs : le Sales Coach choisit le deal, filtre les meetings internes, analyse, récapitule, écrit les faits du call) avec **qui** les a déclenchés ; puis par user, user × feature, derniers appels, catalogue des modèles. Périodes : today, 7 j, 30 j, 3 mois, tout, mois en cours, mois dernier, ou `?range=YYYY-MM`. Boutons "Preview" / "Send now" du bilan Slack mensuel.
  - **Bilan Slack mensuel** : le 1er de chaque mois à 7h UTC, DM à Arthur avec le coût du mois précédent (mois UTC) : total et écart avec le mois d'avant, coût par feature avec chaque appel et les 3 plus gros déclencheurs, puis coût par personne. Si `usage_logs` est illisible, un message d'erreur part au lieu d'un bilan à 0 $. Code : [lib/usage/monthly-slack.ts](lib/usage/monthly-slack.ts).
  - **Une seule source de chiffres** : [lib/usage/report.ts](lib/usage/report.ts) lit **toutes** les lignes de la période (pagination par 1000 : l'ancienne page ne chargeait que les 1000 derniers appels, environ 10 jours, d'où des features absentes) et agrège ; [lib/usage/catalog.ts](lib/usage/catalog.ts) range chaque clé `feature` dans sa feature produit avec libellé et description (clé inconnue : groupe de son préfixe, sinon "Other", jamais perdue) ; [lib/usage/pricing.ts](lib/usage/pricing.ts) porte les tarifs. Page admin, accueil admin (coût par user), bilan Slack et `get_ai_usage` passent tous par là.
  - **Conventions de coût** : prix publics Anthropic par modèle, écriture cache x1,25, lecture cache au prix du modèle (x0,1 sur Haiku 4.5, x0,05 sur Sonnet 5.5), Batch API -50 % (feature suffixée `_batch`), modèle inconnu compté au tarif Sonnet 4.6 et signalé. C'est une **estimation depuis nos logs**, pas la facture : un appel fait hors CoachelloHQ (Claude Code, `claude -p` sur l'abonnement, autre app sur la même clé) n'y est pas. Les tokens de cache sont loggés à part depuis le 2026-12-04 (migration `usage_logs_cache_tokens.sql`) ; avant, le chat, les agents et le prospecting les repliaient dans `input_tokens` (lecture x0,1, légère surestimation sur Sonnet 5.5) et le scoring des deals les ignorait.
- **Idea box** (`/admin/ideas`) : toutes les idées déposées depuis le dashboard, la plus récente en premier — auteur, texte intégral, date, et une corbeille par ligne. Le texte n'est jamais tronqué (sinon il faudrait ouvrir la base pour le lire) et il n'y a **pas de statut ni de vote** : une colonne de workflow qu'on n'entretient pas ment plus qu'elle n'informe. Le dépôt notifiant déjà par DM Slack, cette page sert la relecture à froid, pas la veille. Code : [lib/ideas/](lib/ideas/).
- **AE Sales Activity** (`/admin/ae-activity`) : vue manager de l'activité commerciale par AE. Reps **dynamiques** (tous les `users.is_sales = true` avec un `hubspot_owner_id`). Sélecteurs rep + granularité (semaine / mois / trimestre / semestre / **année**). Par rep : prospection (appels, **cold call vs appel sur un deal**, emails, dispositions), meetings (bookés, tenus Claap, inbound), funnel, deals, win rate avec deltas période sur période, **note Claap moyenne du mois** (`sales_coach_analyses.score_global`) et **revenu facturé vs objectifs par trimestre** pour les trois flux **New (AE) / Renew (AM) / Renew (CSM)**, avec le détail **target vs facturé par compte** (« by account → », même vue que sur `/dashboard`) (source : Google Sheet « Dashboard revenue 2026 », pas HubSpot, car le montant des deals HubSpot est peu fiable), et zone **Pilotage global** (deals gagnés de l'année, win rate, raisons de closed-lost) volontairement hors des filtres de rep et de période. Cache Supabase (`ae_activity_snapshots`), refresh **quotidien** (cron 6h UTC) + refresh ciblé à l'ouverture d'un dashboard périmé + gros bouton manuel avec date du dernier refresh. Détail : [__documentation/ae-activity-dashboard-plan.md](__documentation/ae-activity-dashboard-plan.md). Code : [lib/ae-activity/](lib/ae-activity/), contrôle des chiffres : `npx tsx scripts/check-ae-activity.ts` et `npx tsx scripts/check-revenue-sheet.ts`.

  Conventions de mesure, contre-intuitives mais assumées :
  - **Appel abouti = durée ≥ 60s** (`hs_call_duration`), pas la disposition `Connected` : le dialer la pose par défaut (on trouve des appels de 2s marqués « Connected »), ce qui affichait un taux de connexion de ~91% au lieu des ~9% réels.
  - **Taux « Connected » calculé sur les seuls cold calls** (`connectedColdCalls / callsCold`), pas sur tous les sortants : un appel à un contact déjà sur un deal est un rendez-vous convenu, il aboutit presque toujours et gonflait un indicateur censé mesurer la capacité à accrocher un inconnu. La card **Cold calls** met en avant le nombre de cold, le total sortant passe en sous-texte.
  - **Cold vs « on a deal »** : un appel ou un email sortant est « sur un deal » si au moins un contact associé a `num_associated_deals > 0`. Sinon il compte en prospection, y compris s'il n'a aucun contact associé. Même critère pour les deux, dans [lib/ae-activity/fetch-hubspot.ts](lib/ae-activity/fetch-hubspot.ts) (`hasAssociatedDeal`). Conséquence assumée : un email vers un compte client sans deal ouvert tombe en prospection, c'est le prix d'un critère vérifiable d'un coup d'œil depuis la fiche contact HubSpot. Quand les associations HubSpot ne répondent pas, les engagements restent **non classés** (`cold` et `on a deal` à 0 sans que le total bouge) et un warning `calls_split` / `emails_split` le dit explicitement, plutôt que de laisser lire un faux « 0 prospection ».
  - **Emails = tous les sortants** (`hs_email_direction != INCOMING_EMAIL` filtré côté HubSpot), hors artefacts de calendrier (`Accepted:`, `Refused:`…). La card « Prospecting emails » n'affiche que la part cold ; le reste est indiqué en sous-texte.
  - **Meetings bookés = Slack `#new-meetings`** (1 message top-level d'un humain = 1 meeting), source de vérité des disco bookées ; HubSpot date les meetings à leur tenue et rate ceux qui ne sont pas logués. Repli automatique sur HubSpot si le canal Slack n'est pas configuré.
- **Deal Review** (`/admin/ae-activity?tab=deals`, second onglet de la page AE Sales Activity) : revue de pipeline **deal par deal**, vue globale et par AE. Une ligne par deal ouvert du pipeline sales avec la note IA `/100` (cache `deal_scores`), le montant, l'étape, les **touch points** (`num_contacted_notes` : calls, emails, meetings, LinkedIn, SMS loggés dans HubSpot) et leur **écart à la médiane de l'étape**, les meetings Claap analysés + note moyenne, la fraîcheur (jours dans l'étape · jours depuis le dernier contact) et des alertes (jamais touché, stalled, 0 contact). Bande **par AE** : pipeline, médiane de touch points, stalled, sans contact >14j, sans prochaine étape, win rate, cycle médian et *touches to close*. Clic sur une ligne → panneau de détail existant de `/deals?dealId=<id>`, rien n'est redupliqué. Fetch **live** HubSpot (~2s, pas de snapshot ni de cron), nurture masqué par défaut avec un toggle. Garde-fous assumés : une médiane d'étape n'est publiée qu'à partir de 5 deals ouverts, un win rate qu'à partir de 5 deals clos, un cycle qu'à partir de 3 gagnés. Win rate restreint au pipeline sales (les renouvellements Customer Success sont exclus, contrairement à AE Sales Activity). Code : [lib/deal-review/](lib/deal-review/), contrôle des chiffres : `npx tsx scripts/check-deal-review.ts`.
- **RAG Insights** (`/admin/rag`) : observabilité de CoachelloAI. Répertorie **toutes** les questions posées à l'agent (chat web `chat_jobs` + Slack `slack_chat_threads`, relus rétroactivement, aucune instrumentation ajoutée au chat), les catégorise (10 catégories fermées), flagge `knowledge` (Notion) vs `sales` (CRM), et estime la **satisfaction 0-100** par tour. Deux signaux : le 👍/👎 explicite posé sous la réponse dans le chat (`chat_jobs.feedback`, prioritaire) et un juge Claude qui regarde la cohérence, la présence de sources et la **réaction du user au tour suivant** (reformulation, "non", correction). Onglet **Notion gaps** : Claude croise les questions ratées avec le registre du pack `notion_knowledge` et l'arbre live 🧭 DATABASE pour sortir les trous, les pages à enrichir et les pages à créer. Cache Supabase (`rag_question_analyses`, un tour n'est jamais réanalysé), refresh hebdo (cron lundi 7h UTC) + boutons manuels "Refresh analysis" et "Send Slack recap". **Onglet Questions en live** : la page poll `/api/admin/rag/live` toutes les 15 s et affiche les questions **avant** tout passage du juge, avec leur état (`Answering…` pour un job chat en cours, `Awaiting analysis` pour une réponse pas encore notée) ; elles sont reconstruites à la volée depuis `chat_jobs` / `slack_chat_threads` ([lib/rag-insights/live.ts](lib/rag-insights/live.ts)), sans écriture ni appel LLM, et prennent leur verdict au prochain run. Recap Slack hebdo (7 derniers jours) : DM Arthur en test, Arthur + `RAG_INSIGHTS_RECIPIENTS` en prod. Il donne notamment le **nombre de questions par personne, web et Slack séparés** (`usageByUser`, [stats.ts](lib/rag-insights/stats.ts)), compté sur les tours analysés, donc les mêmes chiffres que le total du message ; une conversation Slack dont l'auteur n'a pas de compte CoachelloHQ apparaît en "Unlinked Slack user". Code : [lib/rag-insights/](lib/rag-insights/).

---

## 2. Stack technique

| Couche | Technologie | Version |
|--------|-------------|---------|
| Framework | Next.js App Router | 16.1 |
| Language | TypeScript | 5 |
| UI | React | 19.2 |
| CSS | Tailwind CSS | 4 |
| Auth | Clerk (Google OAuth) | 7 |
| Base de données | Supabase (PostgreSQL) | — |
| IA | Anthropic Claude (Haiku / Sonnet / Opus) | SDK 0.79 |
| Data fetching | SWR | 2.4 |
| Charts | Recharts | 3.8 |
| Icônes | Lucide React | 0.577 |
| Markdown | react-markdown + remark-gfm | 10 |
| Hosting | Netlify (build + scheduled functions) | — |
| Recherche web | Tavily API | — |
| Enrichissement LinkedIn | Bright Data (SERP + datasets) | — |

> **Modèle IA par défaut** : `claude-haiku-4-5-20251001` (sauf exceptions documentées par feature, ex. Sales Coach analyse et récap sur `claude-sonnet-5-5` depuis le 2026-12-04, outils en `strict: true` car Sonnet 5.5 refuse le `tool_choice` forcé). Configurable globalement (admin) et par utilisateur via la table `guide_defaults` (clé `model_preferences`). Modèles disponibles : Haiku (`claude-haiku-4-5-20251001`), Sonnet (`claude-sonnet-5-5`, $2 / $10 par MTok), Opus (`claude-opus-4-6`, `claude-opus-4-8`).
>
> **Compatibilité modèles** ([lib/models/compat.ts](lib/models/compat.ts)) : Sonnet 5.5 refuse le `tool_choice` forcé et `thinking: disabled` (400), et pense par défaut (adaptive thinking, décompté de `max_tokens`). Tout appel dont le modèle vient d'une préférence passe donc par `withForcedTool(params, toolName)` (sortie structurée via outil) ou étale `...noExtendedThinking(model)` (génération simple, même profil coût/latence que Sonnet 4.6 sans thinking), et lit le texte avec `textOf(content)`, jamais `content[0]`. Seule la boucle agentique du chat (et des agents) garde l'adaptive thinking, avec `max_tokens` 16000. Migration des préférences stockées : `supabase/migrations/sonnet_5_5.sql`.

---

## 3. Intégrations externes & clés API

### Anthropic (Claude)
- **Usage** : agent IA, scoring deals, briefings, veille, génération emails, sales coaching, analyse leads, keyword relevance, summarisation Claap…
- **Auth** : clé API par utilisateur (chiffrée AES-256-GCM en DB) ; fallback global `ANTHROPIC_API_KEY`
- **Assigner** : `/admin` → utilisateur → coller la clé
- **Code** : `lib/auth.ts` (`getAuthenticatedUser` renvoie la clé déchiffrée)

### HubSpot
- **Usage** : contacts, deals, companies, engagements, pipelines, owners, création de tâches
- **Auth** : Private App access token (`HUBSPOT_ACCESS_TOKEN`)
- **API** : HubSpot CRM v3 (`api.hubapi.com/crm/v3/`)
- **Portal ID** exposé côté client via `NEXT_PUBLIC_HUBSPOT_PORTAL_ID`

### Slack
- **Usage** : lecture canaux (notamment `#1a-new-incoming-leads`), envoi DM/messages depuis l'agent, alertes deals, sales coach, leads orphelins
- **Auth** : Bot Token (`SLACK_BOT_TOKEN`) + User Token (`SLACK_USER_TOKEN`) + Signing Secret
- **Scopes** : `channels:history`, `channels:read`, `chat:write`, `users:read`, `files:read`, `reactions:read` (confirmations ✅ / ❌ de la bascule HubSpot, événement `reaction_added` abonné)
- **Formatage des messages** : Slack ne parle pas markdown mais **mrkdwn**. Tout texte écrit par Claude passe par [toSlackMrkdwn](lib/slack/mrkdwn.ts) avant l'envoi : titres `#` → gras, `**gras**` → `*gras*`, `*ital*` → `_ital_`, `[texte](url)` → `<url|texte>`, listes → `•`/`◦`, tableaux → bloc de code aligné, `---` supprimé. Les blocs de code sont mis de côté avant conversion (leur contenu n'est jamais transformé) et refermés proprement quand une réponse longue est découpée en plusieurs messages.

### Gmail, Google Calendar, Google Drive, GA4, Search Console
- **Usage unifié** : OAuth Google par utilisateur (refresh token chiffré en DB, access token auto-renouvelé)
- **Scopes** : `gmail.send`, `gmail.readonly`, `gmail.compose`, `calendar.readonly`, `drive.readonly`, `analytics.readonly`, `webmasters.readonly`
- **Redirect URI** : `{NEXT_PUBLIC_APP_URL}/api/gmail/callback`
- **Variables** : `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
- **Drive (admin)** : un refresh token Drive global est stocké via `/api/admin/drive-token` (`GOOGLE_DRIVE_REFRESH_TOKEN` en fallback) pour les recherches Drive de l'agent IA
- **Lecture Drive (CoachelloAI + agents, [lib/chat/tools/drive.ts](lib/chat/tools/drive.ts))** : le type réel du fichier est lu dans ses métadonnées, pas pris au modèle. Docs et Slides sont exportés en texte, un **Google Sheet natif est exporté en xlsx** (le téléchargement direct `alt=media` y renvoie 403 et l'export texte n'existe pas pour les Sheets), un .xlsx est téléchargé ; les classeurs sont rendus en CSV onglet par onglet (tous les onglets s'ils tiennent sous 12 000 caractères). Les outils acceptent un ID ou une URL `docs.google.com`. Un fichier n'est lisible que s'il est partagé avec le compte Google du refresh token Drive (aujourd'hui arthur@coachello.io : son Mon Drive, le Drive partagé "Coachello" et les fichiers partagés avec lui). **Fichiers réservés** : le plan d'amélioration est refusé par ces outils (voir `get_improvement_plan`).
- **Search Console** : `SEARCH_CONSOLE_SITE_URL` à configurer

### Tavily
- **Usage** : veille concurrentielle, briefings, chat (outil `web_search`), enrichissement prospect, intel agents
- **Auth** : `TAVILY_API_KEY`
- **Code** : [lib/tavily.ts](lib/tavily.ts)

### Bright Data
- **Usage** : enrichissement LinkedIn (résolution profils, posts entreprise, recherche people/companies) + veille marché (SERP Google : Web, News, Maps, Shopping…)
- **Auth** : `BRIGHTDATA_API_KEY` + `BRIGHTDATA_SERP_ZONE` + `BRIGHTDATA_LINKEDIN_DATASET_ID`
- **Code** : [lib/brightdata/serp.ts](lib/brightdata/serp.ts) (SERP, synchrone), [lib/brightdata/linkedin.ts](lib/brightdata/linkedin.ts) (adaptateur LinkedIn), [lib/brightdata/dataset.ts](lib/brightdata/dataset.ts) (datasets async)
- **Banc d'essai** : page `/scrape-test` (LinkedIn + suite SERP complète)
- **Panne silencieuse (à connaître)** : quand le compte Bright Data est suspendu (facturation) ou la zone coupée, l'API répond **HTTP 200 avec un corps vide** et ne met le motif que dans les en-têtes `x-brd-err-code` / `x-brd-err-msg`. Tout ce qui dépend de la SERP (Signals, veille marché watchlist, recherche de profils) renvoie alors « 0 résultat » sans erreur. `fetchSerp` détecte désormais ces en-têtes : `ok: false` + DM Slack d'alerte crédit sur les codes facturation (`client_10020` = compte suspendu). Vérif en 5 s : `curl -s -D - -o /dev/null -X POST https://api.brightdata.com/request -H "Authorization: Bearer $BRIGHTDATA_API_KEY" -H "Content-Type: application/json" -d '{"zone":"salesos_serp","url":"https://www.google.com/search?q=test&brd_json=1","format":"raw"}'`

### Claap
- **Usage** : enregistrements meetings, transcripts, déclenchement Sales Coach + recap Slack post-meeting (template Plusgrade)
- **Auth** : `CLAAP_API_TOKEN` + `CLAAP_WEBHOOK_SECRET`
- **Webhook** : `/api/webhooks/claap` → crée une row `sales_coach_analyses`, fan-out analyse coaching (prospects) + recap structuré (clients & prospects)
- **Routing Slack du recap** : `SLACK_MODE` (`test`=DM à `CLAAP_NOTE_SLACK_TEST_USER`, défaut Arthur Czernichow ; `prod`=DM aux participants Coachello du meeting, qui forwardent ensuite dans `#12-everything-clients` ou `#11-everything-prospects` selon audience)
- **Détection Client vs Prospect** : closed-won OU pipeline label `Customer Success` → client (1 seul message Slack, recap sans lien CoachelloHQ) ; sinon prospect (2 messages : analyse coaching DM + recap)
- **Code** : [lib/claap.ts](lib/claap.ts), [lib/sales-coach/run-analysis.ts](lib/sales-coach/run-analysis.ts), [lib/sales-coach/meeting-recap.ts](lib/sales-coach/meeting-recap.ts), [lib/sales-coach/slack.ts](lib/sales-coach/slack.ts)

### WordPress
- **Usage** : récupération articles blog (contenu, catégories, tags, featured media), génération de drafts au format ACF Post Builder
- **Auth** : `WORDPRESS_API_URL` (endpoint REST)
- **Code** : [lib/wordpress.ts](lib/wordpress.ts), [lib/wordpress-seo.ts](lib/wordpress-seo.ts)

### Clerk
- **Usage** : authentification (Google OAuth uniquement)
- **Auth** : `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` + `CLERK_SECRET_KEY`
- **Routes publiques** : `/sign-in`, `/api/gmail/callback`, webhooks

### Supabase
- **Usage** : PostgreSQL (utilisateurs, conversations, scores, signaux, leads, briefings, marketing, sales coaching, intel agents…)
- **Auth** : `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` (accès admin depuis API routes)
- **Code** : [lib/db.ts](lib/db.ts)

---

## 4. Variables d'environnement

Fichier : `.env.local` (local) / Variables d'environnement Netlify (production).

```env
# Clerk — Authentification
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_live_...
CLERK_SECRET_KEY=sk_live_...

# Supabase
SUPABASE_URL=https://xxxx.supabase.co
SUPABASE_SERVICE_ROLE_KEY=eyJ...

# Chiffrement AES-256-GCM (64 chars hex)
ENCRYPTION_SECRET=

# Anthropic Claude (fallback si l'utilisateur n'a pas de clé)
ANTHROPIC_API_KEY=sk-ant-...

# HubSpot
HUBSPOT_ACCESS_TOKEN=pat-...
HUBSPOT_CLIENT_SECRET=
HUBSPOT_WEBHOOK_TARGET_URL=
NEXT_PUBLIC_HUBSPOT_PORTAL_ID=

# Slack
SLACK_BOT_TOKEN=xoxb-...
SLACK_USER_TOKEN=xoxp-...
SLACK_SIGNING_SECRET=
LEADS_ORPHAN_CHANNEL=C0XXXXXX   # ID du canal pour alertes leads orphelins
LEAD_VALIDATOR_EMAIL=            # (optionnel) email (table users) de la seule personne qui valide les leads dans le fil de #1a. Défaut : quentin@coachello.io

# Google OAuth (Gmail + Calendar + Drive + GA4 + Search Console)
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GOOGLE_DRIVE_REFRESH_TOKEN=     # refresh token Drive partagé (fallback)
SEARCH_CONSOLE_SITE_URL=https://coachello.io/
NEXT_PUBLIC_APP_URL=https://votre-app.netlify.app

# Tavily
TAVILY_API_KEY=tvly-...

# Bright Data (LinkedIn + SERP Google)
BRIGHTDATA_API_KEY=
BRIGHTDATA_SERP_ZONE=salesos_serp
BRIGHTDATA_LINKEDIN_DATASET_ID=

# Claap
CLAAP_API_TOKEN=
CLAAP_WEBHOOK_SECRET=
CLAAP_NOTE_SLACK_TEST_USER=     # nom affichage Slack pour DM en mode "test" (default: Arthur Czernichow)

# WordPress
WORDPRESS_API_URL=https://coachello.io/wp-json

# Sécurité / cron
CRON_SECRET=                    # protège les endpoints cron
INTERNAL_SECRET=                # protège les Netlify Functions internes

# Apollo (sourcing Prospecting, Watch List, Signals)
APOLLO_API_KEY=                 # recherche gratuite, reveal d'email = 1 crédit

# Prospecting (envoi des séquences)
PROSPECTING_SEND_MODE=          # off (défaut, rien ne part) | allowlist (seuls les destinataires listés) | live
PROSPECTING_SEND_ALLOWLIST=     # en mode allowlist : emails ou @domaines séparés par des virgules
NEXT_PUBLIC_HUBSPOT_PORTAL_ID=  # liens vers les fiches HubSpot depuis l'UI

# Slack routing (sales coach + recap + admin alerts)
SLACK_MODE=                     # "prod" (DM aux sales) | "test" (default, DM Arthur)
DEALS_SALES_PIPELINE_ID=        # (optionnel) id du pipeline sales pour AE Activity. Défaut : "default".

# Clients (closed-won enrichment)
CLIENTS_AUTO_ENRICH=                  # "false" (test) bloque l'enrichissement auto au webhook ; un admin le lance via Options > Run enrichment sur /clients/[id]. Unset ou "true" : auto.
CLIENTS_ENRICHMENT_DEAL_WHITELIST=    # liste CSV de dealIds HubSpot. Si défini ET auto-enrich activé, seuls ces deals déclenchent Claude au passage closed-won ; les autres restent en pending (manuel).

# AE Sales Activity (dashboard admin /admin/ae-activity)
AE_REVENUE_DRIVE_FILE_ID=             # (optionnel) fileId Drive du "Dashboard revenue 2026 .xlsx". Défaut : le fichier partagé actuel.

# Plan d'amélioration (outil agents get_improvement_plan)
IMPROVEMENT_PLAN_DRIVE_FILE_ID=       # (optionnel) fileId Drive du "Coachello - improvement plan + ownership.xlsx". Défaut : le fichier actuel (Quentin).
AE_ACTIVITY_START=                    # (optionnel) date de départ des métriques (défaut 2026-01-01).
SLACK_NEW_MEETINGS_CHANNEL=           # (optionnel) id du canal Slack #1y-new-meetings (meetings auto-déclarés). Inerte si absent.

# RAG Insights (page admin /admin/rag + recap Slack hebdo)
RAG_INSIGHTS_SLACK_MODE=              # "prod" (DM Arthur + RAG_INSIGHTS_RECIPIENTS) | "test" (défaut, DM Arthur seul)
RAG_INSIGHTS_RECIPIENTS=              # (optionnel) emails destinataires en prod, séparés par des virgules. Défaut : gaspard@coachello.io
NOTION_ROOT_PAGE_ID=                  # (optionnel) racine 🧭 DATABASE, partagée avec l'explorateur Notion. Défaut : la page actuelle.

# Pot d'équipe (/pot + annonces #office-life)
TEAM_POT_SLACK_MODE=                  # (optionnel) "test" = DM Arthur au lieu de #office-life. Défaut : #office-life

# Boîte à idées (dashboard /dashboard → DM Slack)
IDEAS_NOTIFY_SLACK_USER=              # (optionnel) nom affichage Slack qui reçoit le DM à chaque idée. Défaut : CLAAP_NOTE_SLACK_TEST_USER (Arthur)

# Alerte crédit épuisé (Claude, Apollo, HeyGen, Bright Data, Tavily)
CREDIT_ALERT_RECIPIENTS=              # (optionnel) emails DM Slack en cas de crédit à sec, séparés par des virgules. Défaut : gaspard@coachello.io (Arthur est toujours ajouté)
```

> Ne jamais committer `.env.local`. Il est dans `.gitignore`.

---

## 5. Structure du projet

```
app/
  page.tsx                          # CoachelloAI (nouveau chat) -> ChatWorkspace
  c/[id]/page.tsx                   # Une conversation : chat complet (auteur) ou lecture seule (partagée)
  layout.tsx                        # Layout global (Clerk + sidebar + SWR provider)
  error.tsx / not-found.tsx
  _components/                      # Composants partagés app (ChatInputBar, ChatTabs, etc.)

  briefing/page.tsx                 # Briefing meetings
  deals/page.tsx                    # Pipeline Kanban + scoring + analyse
  prospecting/page.tsx              # Recherche contacts + emails
  mass-prospection/page.tsx         # Campagnes prospection
  clients/page.tsx                  # Clients post-signature (CS)
    clients/[id]/page.tsx           # Fiche client v2 : header + onglets Key insights / Knowledge / To do / HubSpot cleaner (_components/tabs/)
  lists/page.tsx                    # Redirect vers /watchlist?tab=lists
  watchlist/page.tsx                # Watch List : onglets Accounts + Lists
    watchlist/[id]/page.tsx         # Détail compte : AE analysis + news
  marketing/page.tsx                # Hub marketing (Overview, Articles, SEO, Content, Leads)
    marketing/leads/page.tsx
    marketing/linkedin/page.tsx
  sales-coach/page.tsx              # Debriefs meetings Claap
  prompt/page.tsx                   # Éditeur prompt système
  settings/page.tsx                 # Intégrations + préférences
  admin/page.tsx                    # Admin (users + Sales toggle, modèles, guides)
    admin/logs/page.tsx             # Logs & usage
    admin/ae-activity/page.tsx      # Pilotage sales : onglets AE Activity + Deal Review (?tab=deals)
    admin/rag/page.tsx              # RAG Insights (questions, satisfaction, trous Notion)
  pokedex/page.tsx                  # Répertoire outils Coachello
  pot/page.tsx                      # Pot d'équipe 2026 (hors navigation, lien direct)

  # Placeholders « Coming Soon »
  scoring/ search/ sequences/ knowledge/ followup/ slack/ health/

  sign-in/[[...sign-in]]/page.tsx   # Connexion Clerk

  api/
    chat/                           # Agent IA streaming (HubSpot + Slack + Drive + Web)
    ask-context/                    # Q/R streaming sur un contexte deal/meeting
    conversations/                  # CRUD conversations & messages + toggle de partage
    briefing/                       # gather + synthesize + send-slack
    calendar/                       # events + status
    gmail/                          # connect + callback + send + draft + search + status
    hubspot/                        # auto-link-owner
    deals/                          # list + details + score(-all) + analyze + [id]/linkedin
    prospection/                    # search + ai-search + details + generate(-bulk) + people-search
    mass-prospection/               # campaigns CRUD + generate + send + csv-parse
    intel/                          # [id] + agents/[id] (run/runs/diagnostic) + admin (scope-companies, sales-reps, targets, competitor-*) + enrich/* + list
    enrich/                         # Voir intel/enrich/* (resolve-email, hubspot-search, lists/[id], ...)
    watchlist/                      # accounts + accounts/[id]/prospects + companies/[id]/(briefs,notes) + sales-reps
    outreach/                       # counts (badge "X échanges" par contact)
    marketing/                      # blog + content + events + leads(+sync,file,funnel,orphan-alerts) + linkedin(posts,competitors) + overview + seo + seo-trends
    sales-coach/                    # list + claap-recordings + [id](+draft-email,reanalyze,resend-slack,resolve-deal,change-deal) + analyze/[id] + backfill + recover-stuck + trends
    linkedin/                       # profile + company + search + message + scan + weekly-scan + status + init-monitoring + setup-radar
    prompt/                         # get/set instructions utilisateur + /default
    prospection-guide/              # CRUD guide prospection user
    settings/                       # bot-guide + briefing-guide + guide
    user/me                         # profil courant
    admin/                          # users + guides + set-key + drive-token + ga4-debug + model-preferences + reset-guides
    webhooks/                       # claap + hubspot-closed-won

lib/
  auth.ts                 # getAuthenticatedUser() — Clerk + Supabase + Claude key
  db.ts                   # Client Supabase (lazy)
  crypto.ts               # AES-256-GCM
  admin.ts                # Vérification droits admin
  utils.ts                # Utilitaires divers
  log-usage.ts            # Logging Claude → usage_logs
  usage/                  # Coût de l'IA : tarifs, catalogue des features, agrégation, bilan Slack mensuel

  # Intégrations
  hubspot.ts              # Client HubSpot (contacts, deals, companies, associations)
  gmail.ts                # Refresh token + MIME builder
  google-calendar.ts      # Événements Calendar
  google-analytics.ts     # GA4 client (KPIs, trafic)
  google-search-console.ts# GSC client (keywords, cannibalisation, trends)
  ga4-catalog.ts          # Catalogue métriques/dimensions GA4
  tavily.ts               # Tavily client
  brightdata/             # Bright Data : serp.ts (SERP) + linkedin.ts (adaptateur) + dataset.ts (async)
  claap.ts                # Claap API
  wordpress.ts            # WP REST + ACF Post Builder
  wordpress-seo.ts        # Score SEO technique articles /20
  slack-leads.ts          # Sync Slack → leads (#1a-new-incoming-leads)
  slack-mrkdwn.tsx        # Slack mrkdwn → React (emojis, formatting)

  # Domaines métier
  deal-scoring.ts         # 3 modèles × 6 dimensions de scoring
  signal-scoring.ts       # Scoring signaux marché (outil Claude + prompt)
  lead-analysis.ts        # Analyse leads + matching HubSpot
  keyword-relevance.ts    # Classification SEO keywords (batch)
  prospect-enrichment.ts  # Enrichissement contexte entreprise (Tavily)
  fuzzy-match.ts          # Jaro-Winkler pour matching HubSpot
  target-companies.ts     # ICP targets dynamiques (DB + fallback)
  business-context.ts     # Contexte métier Coachello + hash
  intel-types.ts          # Types listes/enrichissement (EnrichmentList, HubspotCriteria, ...)
  intel/
    company-contact-ids.ts   # Résolution contacts HubSpot pour le builder de listes
    push-list-to-hubspot.ts  # Push d'une liste vers HubSpot (contacts + dédup)
  models/
    get-model-preference.ts  # Résout le modèle Claude configuré (admin) par feature
  watchlist/
    briefs.ts             # Helpers DB + types BriefContent (ae_analysis | news)
    fetch-news.ts         # Posts LinkedIn (Bright Data dataset) + veille marché SERP
    analyze-market-news.ts# Catégorisation + synthèse Claude des signaux marché
    fetch-company-recap.ts# Historique HubSpot (deals + engagements) + résolution Company
    resolve-hubspot-company.ts # Lazy resolve scope_company -> hubspot_company_id
    run-ae-analysis.ts    # Prompt Claude + emit_ae_analysis tool pour le brief AE Analysis
  scope-companies.ts      # CRUD scope_companies + parsing CSV
  marketing-types.ts      # Types dashboard marketing
  default-guide.ts        # Réexport (compat)

  mcp/
    tools.ts              # Outils exposés (registre - modules génériques - WRITE_TOOLS)
    server.ts             # Server MCP par requête (Streamable HTTP sans état, JSON) + timeout
    instructions.ts       # Instructions du handshake (contexte, équipe, conventions, Notion, guides)
    tokens.ts             # Jetons personnels (hash sha256, expiration, révocation)

  guides/
    bot.ts                # DEFAULT_BOT_GUIDE — prompt CoachelloAI
    briefing.ts           # Guide briefing meeting
    prospection.ts        # Guide prospection (5 règles B2B)
    sales-coach.ts        # Guide sales coach (scoring meetings)

  sales-coach/
    run-analysis.ts       # Orchestration analyse meeting Claap
    slack.ts              # Post résultats Slack
    talk-ratio.ts         # % parole interne vs externe
    language.ts           # Langue de sortie imposée + vérifiée (analyse + recap)
    internal-meeting.ts   # Juge "meeting interne" du webhook Claap

  design/
    tokens.ts             # Couleurs + spacing (miroir des CSS vars)

  hooks/                  # Wrappers SWR côté client
    use-deals / use-marketing / use-sales-coach /
    use-enrichment / use-calendar-events / use-gmail-status /
    use-user-me / use-watchlist / use-watchlist-company /
    use-gmail-threads / use-outreach-counts

components/
  sidebar/                # SidebarContext + toggle
  sidebar.tsx             # Sidebar principale
  ask-claude.tsx          # Composant chat embarqué
  prefetch.tsx            # Préchargement SWR
  swr-provider.tsx        # Provider SWR global
  coming-soon.tsx         # Placeholder pages futures
  ui/                     # bant-card, card, score-badge, score-gauge, stat-pill,
                          # section-header, page-header, list-item, progress-bar,
                          # confidence-badge, connector-chip, empty-state, etc.

middleware.ts             # Clerk auth middleware
netlify/functions/        # Scheduled functions (cron) + background jobs
supabase/migrations/      # Migrations SQL (appliquées manuellement)
```

---

## 6. Pages (interface utilisateur)

Voir section 1 pour la description fonctionnelle de chaque module. Cette section liste les points d'entrée et les fichiers à modifier.

| Page | Fichier | Pour modifier |
|------|---------|---------------|
| `/chat` et `/c/[id]` CoachelloAI | [app/_components/chat-workspace.tsx](app/_components/chat-workspace.tsx) | Outils : [app/api/chat/route.ts](app/api/chat/route.ts) — Prompt : [lib/guides/bot.ts](lib/guides/bot.ts) · Vue partagée : [app/c/[id]/page.tsx](app/c/[id]/page.tsx) |
| `/briefing` | [app/briefing/page.tsx](app/briefing/page.tsx) | Collecte : [app/api/briefing/gather/route.ts](app/api/briefing/gather/route.ts) — Synthèse : [app/api/briefing/synthesize/route.ts](app/api/briefing/synthesize/route.ts) — Guide : [lib/guides/briefing.ts](lib/guides/briefing.ts) |
| `/deals` | [app/deals/page.tsx](app/deals/page.tsx) | Scoring : [app/api/deals/score/route.ts](app/api/deals/score/route.ts) — Analyse : [app/api/deals/analyze/route.ts](app/api/deals/analyze/route.ts) — Algo : [lib/deal-scoring.ts](lib/deal-scoring.ts) |
| `/prospecting/*` | [app/prospecting/(hq)/](app/prospecting/(hq)/) (layout + sections) | UI : [app/prospecting/_components/](app/prospecting/_components/) - Logique : [lib/prospecting/](lib/prospecting/) (stores, IA, moteur d'envoi, sources) - API : [app/api/prospecting/](app/api/prospecting/) |
| `/clients` | [app/clients/page.tsx](app/clients/page.tsx) | Enrichissement : [lib/clients/run-enrichment.ts](lib/clients/run-enrichment.ts) — Détail : [app/clients/[id]/page.tsx](app/clients/%5Bid%5D/page.tsx) |
| `/watchlist` | [app/watchlist/page.tsx](app/watchlist/page.tsx) | Onglets Accounts + Lists. Briefs : [lib/watchlist/briefs.ts](lib/watchlist/briefs.ts). Builder de listes : [app/lists/_components/](app/lists/_components/) |
| `/marketing` | [app/marketing/page.tsx](app/marketing/page.tsx) | Routes : [app/api/marketing/](app/api/marketing/) — GA4/GSC : [lib/google-analytics.ts](lib/google-analytics.ts), [lib/google-search-console.ts](lib/google-search-console.ts) |
| `/sales-coach` | [app/sales-coach/page.tsx](app/sales-coach/page.tsx) | Analyse : [lib/sales-coach/run-analysis.ts](lib/sales-coach/run-analysis.ts) — Guide : [lib/guides/sales-coach.ts](lib/guides/sales-coach.ts) |
| `/settings` | [app/settings/page.tsx](app/settings/page.tsx) | — |
| `/admin` | [app/admin/page.tsx](app/admin/page.tsx) | — |
| `/admin/ae-activity` | [app/admin/ae-activity/page.tsx](app/admin/ae-activity/page.tsx) | Onglets : [_components/tabs.tsx](app/admin/ae-activity/_components/tabs.tsx) — Activité : [lib/ae-activity/](lib/ae-activity/) — Deal Review : [lib/deal-review/build.ts](lib/deal-review/build.ts) + [app/api/admin/deal-review/route.ts](app/api/admin/deal-review/route.ts) |
| `/prompt` | [app/prompt/page.tsx](app/prompt/page.tsx) | — |
| `/pot` | [app/pot/page.tsx](app/pot/page.tsx) | Règles : [lib/team-pot/config.ts](lib/team-pot/config.ts) - Calcul : [lib/team-pot/compute.ts](lib/team-pot/compute.ts) - Messages : [lib/team-pot/slack.ts](lib/team-pot/slack.ts) |

---

## 7. API Routes (backend)

### Chat & conversations

| Route | Méthode | Description |
|-------|---------|-------------|
| `/api/chat` | POST | Crée une job CoachelloAI (Background Function, lue par polling de `GET /api/chat/[jobId]`). Outils : HubSpot, Slack, Drive, web_search… `dealId` optionnel : chat coach ciblé sur un deal (brief du deal + Sonnet). |
| `/api/mcp` | POST | Serveur MCP lecture seule (Streamable HTTP sans état, JSON). Auth `Bearer chq_...` (jeton personnel). GET / DELETE : 405. |
| `/api/settings/mcp-tokens` | GET / POST / DELETE | Jetons MCP de l'utilisateur : liste / création (jeton en clair renvoyé une seule fois) / révocation (`?id=`). |
| `/api/ask-context` | POST | Q/R streaming sur un contexte deal/meeting fourni. |
| `/api/conversations` | GET / POST | Liste / créer. |
| `/api/conversations/[id]` | GET / PATCH / DELETE | Détails / renommer / supprimer. |
| `/api/conversations/[id]/messages` | GET / POST | Messages + sauvegarde + titre auto. |
| `/api/prompt` | GET / POST | Récupère / sauvegarde les instructions utilisateur. |
| `/api/prompt/default` | GET | Guide bot par défaut (texte brut). |

### Briefing

| Route | Méthode | Description |
|-------|---------|-------------|
| `/api/briefing/gather` | POST | Collecte multi-source (HubSpot + Gmail + Slack + Tavily + deal_scores). Cache 4h. |
| `/api/briefing/synthesize` | POST | Synthèse Claude → briefing JSON. |
| `/api/briefing/send-slack` | POST | Envoi DM Slack. |

### Calendar / Gmail / HubSpot

| Route | Méthode | Description |
|-------|---------|-------------|
| `/api/calendar/events` | GET | Événements Google Calendar (param `days`, max 50). |
| `/api/calendar/status` | GET | Statut connexion Calendar. |
| `/api/gmail/connect` | GET | OAuth Google (scopes Gmail + Calendar + Drive + GA4 + GSC). |
| `/api/gmail/callback` | GET | OAuth callback → stocke le refresh token chiffré. |
| `/api/gmail/send` | POST | Envoi email (To/CC/BCC, attachments). |
| `/api/gmail/draft` | POST | Création d'un brouillon. |
| `/api/gmail/search` | GET | Recherche dans la boîte. |
| `/api/gmail/status` | GET | `{ connected: boolean }`. |
| `/api/hubspot/auto-link-owner` | GET | Lie l'utilisateur courant à son `hubspot_owner_id`. |

### Deals

| Route | Méthode | Description |
|-------|---------|-------------|
| `/api/deals/list` | GET | Deals actifs + scores cachés (filtres owner/query). |
| `/api/deals/details` | GET | Deal + contacts + entreprise + engagements + score. |
| `/api/deals/score` | POST / GET | Rescore : KUNA par Claude, score BANT calculé en code → cache `deal_scores` (score gardé sur une carte synchronisée). En prod, POST renvoie un job (fonction de fond `deals-rescore-background`) et GET `?jobId=` son état. |
| `/api/deals/score-all` | POST | Bouton "Score all" (appels directs). Le cron passe par la Batch API ([lib/deals/score-batch.ts](lib/deals/score-batch.ts)). |
| `/api/deals/analyze` | POST | Analyse approfondie Claude. |
| `/api/deals/lost` | GET | Colonne Closed lost : deals perdus du Sales Pipeline, pages de 30 (`after`), triés par date de perte ou, avec `sort=reopen`, par date de relance de l'analyse. |
| `/api/deals/loss-analysis` | GET / POST | Analyse de perte : lecture / lancement au clic (Background Function). |
| `/api/deals/[id]/lost-reason` | POST | Écrit la raison de perte corrigée dans `closed_lost_reason` (au clic). |
| `/api/deals/[id]/reopen-task` | POST | Crée la tâche HubSpot de relance proposée par l'analyse de perte (au clic). |
| `/api/deals/[id]/linkedin` | GET / POST | Infos LinkedIn associées à un deal. |

### Prospecting (`/api/prospecting/*`)

Toutes scopées sur l'utilisateur (campagnes strictement perso). Erreurs `{ error }` en anglais.

| Route | Méthode | Description |
|-------|---------|-------------|
| `campaigns` | GET / POST | Liste (+ stats de la vue `prospecting_campaign_stats`) / création (template, étapes IA ou vide). |
| `campaigns/[id]` | GET / PATCH / DELETE | Détail (étapes, stats, persona, Sequence health) / réglages / archivage (`?hard=1` supprime un draft sans envoi). |
| `campaigns/[id]/steps` | PUT | Remplace la séquence (ids conservés ; 409 si réordonnancement après lancement). Une modif rend obsolètes les messages non envoyés. |
| `campaigns/[id]/launch` · `pause` · `resume` · `duplicate` | POST | Cycle de vie. `launch` vérifie la checklist (422 + `blockers`). |
| `campaigns/[id]/leads` | GET / POST | Prospects paginés / precheck (`dryRun`) ou ajout. |
| `campaigns/[id]/generate` | POST | Job IA (recherche + séquence complète) pour une sélection ou un scope (`missing`, `outdated`, `errors`, `all`). |
| `campaigns/[id]/review` | GET | File de Review. |
| `campaigns/[id]/report` | GET | Rapport (stats, perf par étape, réponses par catégorie, série quotidienne). |
| `enrollments/[id]` | GET / PATCH | Fiche prospect dans une campagne / actions (approve, pause, resume, stop, remove, mark_replied, meeting_booked, not_interested, skip_step). |
| `enrollments/bulk` | POST | Actions groupées. |
| `enrollments/[id]/research` | POST | (Re)lance la recherche du prospect. |
| `touches/[id]` | PATCH | Édition manuelle d'un message (ou `revert`). |
| `touches/[id]/regenerate` | POST | Régénère une étape avec consigne. |
| `sources/apollo/search` · `sources/apollo/reveal` | POST | Recherche Apollo (gratuite) / job de reveal d'emails pro (crédits). |
| `sources/hubspot/search` · `sources/hubspot/ai-search` | GET / POST | Contacts HubSpot (filtres / langage naturel). |
| `sources/linkedin` | POST | Job de résolution d'URLs LinkedIn (Bright Data, 50 max). |
| `sources/lists` · `sources/lists/[id]` · `sources/watchlist` · `sources/watchlist/[id]/contacts` | GET | Listes sauvegardées et comptes Watch List comme sources. |
| `tasks` · `tasks/[id]/complete` · `skip` · `snooze` | GET / POST | Tâches manuelles (LinkedIn, appels). |
| `replies` · `replies/[id]` | GET | Qui a répondu (filtres par type : réponses, auto-réponses, bounces ; campagne ; recherche) / détail en lecture seule (message, emails envoyés avant, lien Gmail). |
| `quick` · `quick/[id]` · `quick/[id]/write` · `quick/[id]/send` | GET / POST | Quick email : lots récents, création d'un lot depuis une sélection, écriture IA d'un email, envoi immédiat. |
| `mailbox` · `mailbox/sync` | GET / PATCH / POST | Santé et réglages de la boîte d'envoi / synchro des réponses à la demande. |
| `overview` | GET | Compteurs des onglets (`?repliesSince=` pour le badge Replies) + santé de la boîte. |
| `personas` · `personas/[id]` | GET / PUT | Personas (partagés par l'équipe). |
| `templates` · `templates/[id]` | GET / POST / DELETE | Templates système + sauvegardés. |
| `knowledge` · `knowledge/[id]` · `knowledge/sync` · `knowledge/distill` | GET / POST | Snapshot Notion de la connaissance Coachello, synchro, suggestions de messaging par persona. |
| `ai/propose-sequence` | POST | Brouillon de séquence par l'IA depuis un objectif. |
| `prospects` · `prospects/[id]` · `prospects/[id]/quick-email` | GET / PATCH / POST | Base de prospects, correction, email ponctuel. |
| `suppressions` · `suppressions/[id]` | GET / POST / DELETE | Liste "do not contact" d'équipe. |
| `jobs/[id]` · `jobs/[id]/cancel` | GET / POST | Suivi / annulation d'un job background. |
| `admin/tick` | POST | Admin : exécute le tick d'envoi (dev inline, Netlify : déclenche la function). |

`/api/linkedin/message` (message LinkedIn d'un deal) et `/api/prospection-guide` (house style) restent utilisés hors Prospecting.

### Outreach

| Route | Méthode | Description |
|-------|---------|-------------|
| `/api/outreach/counts` | GET | Compteurs d'emails envoyés par contact (emails + hubspot ids) pour badges UI. |

### Intel — enrichissement & listes (`/api/intel/*`)

> La couche "signaux" (`/api/intel/list`, `/api/intel/agents/*`, radar) a été supprimée avec Market Intel. Il reste l'admin des comptes cibles et le builder de listes (utilisé par la Watch List + Mass Prospection).

| Route | Méthode | Description |
|-------|---------|-------------|
| `/api/intel/admin/scope-companies` (+ `/[id]`, `/bulk-import`, `/hubspot-import`) | GET / POST / PATCH / DELETE | CRUD comptes cibles (table `scope_companies`). |
| `/api/intel/admin/sales-reps` | GET / POST | Sales reps Coachello (target ICP par rep). |
| `/api/intel/admin/targets` | GET / POST | ICP targets globaux. |
| `/api/intel/admin/competitor-{companies,profiles,discover}` | GET / POST | Tracking concurrents LinkedIn (admin). |
| `/api/intel/enrich/lists` (+ `/[id]`, `/[id]/push-hubspot`, `/[id]/relaunch`) | GET / POST / DELETE | Listes de prospects sauvegardées + push HubSpot (BG fn `lists-push-hubspot-background`). |
| `/api/intel/enrich/hubspot-{search,preview,count,owners,stages}` | GET / POST | Recherche/import HubSpot avec filtres (builder de listes). |

### Watchlist

| Route | Méthode | Description |
|-------|---------|-------------|
| `/api/watchlist/sales-reps` | GET | Sales reps + comptage de comptes assignés. |
| `/api/watchlist/accounts` | GET | Liste des `scope_companies` (filtre optionnel par rep). |
| `/api/watchlist/companies/[id]` | GET / PATCH | Détail compte + édition (sector, plateforme, notes). |
| `/api/watchlist/companies/[id]/notes` | POST | Sauvegarde des notes libres. |
| `/api/watchlist/companies/[id]/contacts` | GET | Contacts HubSpot du compte. |
| `/api/watchlist/companies/[id]/verify-roles` | POST | Vérifie via Apollo les postes/entreprises des contacts (sans reveal). Renvoie des propositions, n'écrit rien. |
| `/api/watchlist/companies/[id]/apply-roles` | POST | Applique les changements confirmés : MAJ jobtitle et/ou remplacement de la company associée (primary + retrait des anciennes). |
| `/api/watchlist/companies/[id]/briefs` | GET | État courant des briefs (cache `watchlist_company_briefs`). |
| `/api/watchlist/companies/[id]/briefs/ae-analysis` | POST | Lance la génération du brief AE Analysis (BG fn). |
| `/api/watchlist/companies/[id]/briefs/news` | POST | Rafraîchit la veille (sync : posts LinkedIn Bright Data + veille marché SERP + synthèse Claude). |

### Marketing

| Route | Méthode | Description |
|-------|---------|-------------|
| `/api/marketing/overview` | GET | Dashboard GA4 + Search Console + WordPress + leads timeline. |
| `/api/marketing/blog` | GET | Articles WordPress + stats GA4 + score SEO (scrape fallback). |
| `/api/marketing/seo` | GET / POST | Audits SEO. |
| `/api/marketing/seo-trends` | GET | Tendances de ranking. |
| `/api/marketing/content` | GET / POST | Recommandations + drafts contenu. |
| `/api/marketing/events` | GET / POST | Événements marketing (salons, LinkedIn, nurturing). |
| `/api/marketing/leads` | GET / POST | Leads Slack (sync, filtres, statuts). |
| `/api/marketing/leads/[id]/analyze` | POST | Analyse Claude d'un lead. |
| `/api/marketing/leads/sync` | POST | Resync Slack → DB. |
| `/api/marketing/leads/file` | POST | Import fichier leads. |
| `/api/marketing/leads/funnel` | GET | Métriques funnel. |
| `/api/marketing/leads/orphan-alerts` | POST | **Cron** : alertes leads orphelins. |
| `/api/marketing/linkedin/posts` | GET / POST | Posts LinkedIn concurrents. |
| `/api/marketing/linkedin/competitors` | GET / POST | CRUD concurrents LinkedIn. |

### Sales Coach

| Route | Méthode | Description |
|-------|---------|-------------|
| `/api/sales-coach/list` | GET | Analyses (filtres owner / deal / date). |
| `/api/sales-coach/claap-recordings` | GET | Enregistrements Claap bruts + détection analyses existantes. |
| `/api/sales-coach/[id]` | GET / PATCH / DELETE | Détails / édite / supprime. |
| `/api/sales-coach/[id]/draft-email` | POST | Draft email de suivi. |
| `/api/sales-coach/[id]/reanalyze` | POST | Relance l'analyse. |
| `/api/sales-coach/[id]/resend-slack` | POST | Renvoie l'alerte Slack. |
| `/api/sales-coach/[id]/resolve-deal` | POST | Marque le deal comme résolu. |
| `/api/sales-coach/[id]/change-deal` | POST | Rattache le meeting à un autre deal (ou à un premier deal) et relance l'analyse. |
| `/api/sales-coach/analyze/[id]` | POST | Lance l'analyse complète. |
| `/api/sales-coach/backfill` | POST | Backfill historique. |
| `/api/sales-coach/recover-stuck` | POST | Récupère analyses bloquées. |
| `/api/sales-coach/trends` | GET | Tendances coaching. |

### Settings, Admin, User

| Route | Méthode | Description |
|-------|---------|-------------|
| `/api/user/me` | GET / PATCH | Profil courant. |
| `/api/team-pot/sync` | POST | Synchro du pot d'équipe (cron `Bearer CRON_SECRET` ou admin ; `{ weekly: true }` force le récap, posté dans #office-life hors mode test). |
| `/api/usage/monthly-report` | POST | Bilan mensuel de la consommation Claude en DM Slack à Arthur (cron `Bearer CRON_SECRET` ou admin). Body `{ month?: "YYYY-MM" (défaut : mois précédent, UTC), dryRun?: true (renvoie le texte sans l'envoyer) }`. |
| `/api/settings/guide` | GET / POST | Guide prospection. |
| `/api/settings/bot-guide` | GET / POST | Guide bot. |
| `/api/settings/briefing-guide` | GET / POST | Guide briefing. |
| `/api/admin/users` | GET | Utilisateurs + usage. |
| `/api/admin/users/[id]` | PATCH | Édite un user : `slack_display_name` et/ou `is_sales` (toggle Sales du deal digest). |
| `/api/ideas` | POST | Dépose une idée depuis la boîte à idées du dashboard (tout utilisateur connecté). |
| `/api/admin/ideas/[id]` | DELETE | Supprime une idée traitée ou hors sujet (admin). |
| `/api/admin/set-key` | POST | Assigner clé Claude. |
| `/api/admin/guides` | GET / POST | Guides globaux. |
| `/api/admin/drive-token` | GET / POST | Refresh token Drive partagé. |
| `/api/admin/model-preferences` | GET / PATCH | Préférences modèles globales (clés : chat, briefing, prospection, mass_prospection, deals_*, sales_coach, meeting_recap, clients, marketing). |
| `/api/admin/deal-review` | GET | Deal Review : deals ouverts du pipeline sales + repères par étape + agrégats par AE (fetch live HubSpot, ~2s). |
| `/api/admin/rag` | GET | RAG Insights : tours analysés, agrégats, dernier rapport de gaps, état du run (`?days=7\|30\|90`). |
| `/api/admin/rag/live` | GET | Questions pas encore jugées (`answering` / `analyzing`), pollé toutes les 15 s par l'onglet Questions (`?days=`). |
| `/api/admin/rag/refresh` | POST | Relance l'analyse (background function en prod, inline en local). |
| `/api/admin/rag/send-recap` | POST | Envoie le recap Slack maintenant (ignore l'idempotence). |
| `/api/chat/[jobId]/feedback` | POST | 👍/👎 du user sous une réponse du chat (`rating: "up" \| "down" \| null`). Pas réservé aux admins. |
| `/api/admin/ga4-debug` | GET | Debug configuration GA4. |
| `/api/admin/reset-guides` | POST | Réinitialise les guides par défaut. |

### Webhooks (entrants)

Voir section 11 pour les détails.

---

## 8. Librairies (lib/)

### Authentification & infrastructure
- **[auth.ts](lib/auth.ts)** — `getAuthenticatedUser()` : Clerk → DB → clé Claude déchiffrée. Crée le compte au premier login.
- **[db.ts](lib/db.ts)** — Client Supabase (lazy, service role).
- **[crypto.ts](lib/crypto.ts)** — AES-256-GCM. Pour clés API Claude et refresh tokens OAuth.
- **[admin.ts](lib/admin.ts)** — Vérification des droits admin.
- **[log-usage.ts](lib/log-usage.ts)** — `logUsage()` fire-and-forget → table `usage_logs`. 6e argument optionnel `{ read, write }` pour les tokens de cache (appels avec `cache_control` : chat, agents, scoring des deals, prospecting). Sans la migration `usage_logs_cache_tokens.sql`, le cache est replié dans `input_tokens` (aucune ligne perdue).
- **[usage/](lib/usage/)** — coût de l'IA : `pricing.ts` (tarifs par modèle, cache, Batch), `catalog.ts` (clé `feature` -> feature produit, libellé, description : **ajouter chaque nouvelle clé de `logUsage` ici**), `report.ts` (lecture paginée de `usage_logs` + agrégation feature -> appel -> personne), `monthly-slack.ts` (bilan mensuel en DM à Arthur).
- **[credit-error.ts](lib/credit-error.ts)** — Détection "crédit épuisé" chez un fournisseur payant + message unique côté UI : **"Insufficient credit. See with Gaspard."** (`isCreditText`, `friendlyErrorMessage`, `InsufficientCreditError`). Isomorphe (le front l'importe). Ne matche jamais un rate limit (429), qui se réessaie au lieu de se recharger.
- **[credit-alert.ts](lib/credit-alert.ts)** — Alerte Slack : DM à `CREDIT_ALERT_RECIPIENTS` (défaut `gaspard@coachello.io`) **+ Arthur**, **1 fois par fournisseur et par jour**. La garde vit dans la table `credit_alert_log` (migration [credit_alert_log.sql](supabase/migrations/credit_alert_log.sql)) et non en mémoire : chaque invocation serverless et chaque script local est un process neuf, un throttle local laissait donc passer un DM par run. Base injoignable = alerte envoyée quand même (un signal perdu coûte plus qu'un doublon). `guardCredit()` / `asCreditError()` / `reportInsufficientCredit()` (option `force` pour les tests manuels).
- **[anthropic-client.ts](lib/anthropic-client.ts)** — `anthropicClient()` remplace `new Anthropic()` **partout** (~90 appels) : même client, plus un `fetch` qui repère la réponse crédit d'Anthropic (un 400 "Your credit balance is too low"), alerte Slack et la remplace par un 402 dont le message est déjà celui montré au user. Points branchés en plus : [anthropic-retry.ts](lib/anthropic-retry.ts), [chat/loop.ts](lib/chat/loop.ts) (chat), [apollo/client.ts](lib/apollo/client.ts), [heygen/client.ts](lib/heygen/client.ts), [brightdata/](lib/brightdata/), [tavily.ts](lib/tavily.ts).

### Intégrations
- **[hubspot.ts](lib/hubspot.ts)** — Client HubSpot CRM (contacts, deals, companies, associations batch, context rendering pour l'IA).
- **[gmail.ts](lib/gmail.ts)** — `getGmailAccessToken()` (auto-refresh), `buildRawEmail()` MIME base64url.
- **[google-calendar.ts](lib/google-calendar.ts)** — Événements (max 50).
- **[google-analytics.ts](lib/google-analytics.ts)** — GA4 (KPIs : sessions, users, events, durée, trafic).
- **[google-search-console.ts](lib/google-search-console.ts)** — GSC (keywords : clicks/impressions/CTR/position, cannibalisation, trends).
- **[ga4-catalog.ts](lib/ga4-catalog.ts)** — Catalogue métriques/dimensions pour `/admin/ga4-debug`.
- **[tavily.ts](lib/tavily.ts)** — Recherche web (query, days, depth, max results).
- **[brightdata/](lib/brightdata/)** — Enrichissement LinkedIn (profils, posts, recherche) via SERP + datasets, et veille marché SERP Google.
- **[claap.ts](lib/claap.ts)** — Client API Claap (recordings, transcripts).
- **[wordpress.ts](lib/wordpress.ts)** — Client WP REST + ACF Post Builder.
- **[wordpress-seo.ts](lib/wordpress-seo.ts)** — Score SEO technique /20 (structure, meta, médias, maillage, fraîcheur).
- **[slack-leads.ts](lib/slack-leads.ts)** — Sync `#1a-new-incoming-leads` → table `leads` (messages, fichiers).
- **[slack-mrkdwn.tsx](lib/slack-mrkdwn.tsx)** — Slack mrkdwn → React (emojis).

### Domaines métier
- **[deal-scoring.ts](lib/deal-scoring.ts)** — 3 modèles (Generic, Human Coaching, AI Coaching), 6 dimensions /100, reliability 0–5, helpers UI (`scoreBadge`, `reliabilityLabel`, `healthIndicator`).
- **[signal-scoring.ts](lib/signal-scoring.ts)** — Outil Claude + prompt de scoring des signaux (5 critères : fit ICP, force du fait, fenêtre d'achat, fraîcheur, fiabilité source). L'actionnabilité n'est PAS un critère : elle est vérifiée en aval par l'enrichissement lead.
- **[signals/](lib/signals/)** — Pipeline Signals : `queries.ts` (grille de scan), `sources.ts` (récolte SERP), `classify.ts` (scoring), `resolve-domain.ts` + `email-pattern.ts` + `enrich-lead.ts` (lead joignable), `dedupe.ts`, `run-sweep.ts` (orchestration), `act.ts` (reveal + rédaction + envoi).
- **[lead-analysis.ts](lib/lead-analysis.ts)** — Extraction LLM (email, nom, entreprise), matching HubSpot, snapshots deals, time-to-close.
- **[keyword-relevance.ts](lib/keyword-relevance.ts)** — Classification SEO via Claude (batch, context hash, table `marketing_keyword_relevance`).
- **[prospect-enrichment.ts](lib/prospect-enrichment.ts)** — Enrichissement Tavily (news RH/stratégie) avant prospection.
- **[fuzzy-match.ts](lib/fuzzy-match.ts)** — Jaro-Winkler + normalisation (accents, suffixes corp) pour lookups HubSpot.
- **[target-companies.ts](lib/target-companies.ts)** — ICP (DB `guide_defaults` + fallback hardcodé).
- **[business-context.ts](lib/business-context.ts)** — Contexte métier Coachello + hash (pour invalider les classifications).
- **[intel-types.ts](lib/intel-types.ts)** - Types du builder de listes / enrichissement (`EnrichmentList`, `EnrichmentProfile`, `HubspotCriteria`, `HubspotPushState`).
- **[intel/company-contact-ids.ts](lib/intel/company-contact-ids.ts)** + **[intel/push-list-to-hubspot.ts](lib/intel/push-list-to-hubspot.ts)** - Résolution contacts HubSpot + push d'une liste vers HubSpot (création contacts, dédup email).
- **[models/get-model-preference.ts](lib/models/get-model-preference.ts)** - Résout le modèle Claude configuré dans l'admin (`guide_defaults.model_preferences`) pour une feature, avec fallback. Utilisé par chat, deals, prospection, sales-coach, clients, marketing…
- **[team-pot/](lib/team-pot/)** - Pot d'équipe 2026 (`/pot`) : `config.ts` (règles du jeu), `compute.ts` (calcul pur), `sync.ts` (synchro horaire + envois idempotents), `slack.ts` (messages #office-life), `read.ts` (dernier snapshot).
- **[scope-companies.ts](lib/scope-companies.ts)** - CRUD `scope_companies`, parsing/sérialisation CSV, helper `maybeCreateSalesRep`.
- **lib/clients/** - Enrichissement des comptes post-signature : `run-enrichment.ts` / `run-refresh.ts` (orchestration), `trigger-refresh.ts` (inline local / background Netlify), `prompt.ts` (extraction des fields, dont IT & accès, avec `evidence_date`), `merge-fields.ts` (règle de merge manuel vs IA), `programs.ts` (détection et fusion des programmes du compte) + `program-summary.ts` (lecture des programmes pour handover, To do, checklist, CoachelloAI), `slack-context.ts` (canaux client + #12-everything-clients), `health.ts` + `health-summary.ts`, `insights-ai.ts` + `lifecycle.ts` (Next actions), `todo.ts` (état To do / HubSpot cleaner), `coach-brief.ts`, `deal-recap.ts`, `news.ts` + `rank-news.ts`, `notify-handover.ts` / `notify-reassign.ts` (DM Slack AM/CS).
- **lib/watchlist/** - Brief generation pour la Watch List :
  - `briefs.ts` : helpers DB (upsert/finish ok|error) et types `BriefContent` discriminés par `kind` (`ae_analysis` | `news`).
  - `fetch-news.ts` : posts LinkedIn (Bright Data) + veille marché SERP (synthèse Claude).
  - `fetch-company-recap.ts` : historique HubSpot (deals + engagements) pour un compte.
  - `resolve-hubspot-company.ts` : lazy resolve `scope_company` → `hubspot_company_id` (fuzzy match + cache).
  - `run-ae-analysis.ts` : prompt Claude + tool `emit_ae_analysis` pour le brief AE Analysis.
- **[marketing-types.ts](lib/marketing-types.ts)** - Types dashboard marketing.
- **lib/deal-review/** - Revue de pipeline deal par deal (page `/admin/deal-review`) :
  - `types.ts` : contrat `DealReviewResponse` (lignes de deal, repères par étape, agrégats par AE) + les seuils d'échantillon (`MIN_STAGE_SAMPLE`, `MIN_CLOSED_SAMPLE`, `MIN_WON_SAMPLE`).
  - `build.ts` : `buildDealReview()` — deals ouverts (paginés via `hubspotSearchAll`) + deals clos de la période + owners + scores IA (`deal_scores`) + meetings Claap (`sales_coach_analyses`), puis médianes par étape et agrégats par owner. Chaque source est best-effort et pousse un warning au lieu de casser la page. Réutilise `fetchSalesPipeline()` de [lib/ae-activity/fetch-hubspot.ts](lib/ae-activity/fetch-hubspot.ts) et `listSalesReps()` de [lib/ae-activity/reps.ts](lib/ae-activity/reps.ts).
- **lib/rag-insights/** - Observabilité de CoachelloAI (page `/admin/rag`) :
  - `collect.ts` : reconstruit les tours (question, réponse, pages Notion lues, guides chargés, réaction du user au tour suivant) depuis `chat_jobs` (web) et `slack_chat_threads` (Slack). Exclut les tours déjà analysés. `collectPendingTurns()` est la variante pour le polling : elle ne charge l'historique complet que des tours pas encore jugés (sinon ~5 s par appel) et laisse `userReply` vide, qui ne sert qu'au juge.
  - `live.ts` : les questions telles qu'elles arrivent, avant analyse (`answering` = job chat en cours, `analyzing` = réponse en attente du juge). Lecture seule, aucun LLM : c'est ce que l'onglet Questions poll.
  - `analyze.ts` : juge Claude par lots (catégorie, knowledge vs sales, verdict, satisfaction, `answer_summary`, `issue`, `gap_summary`). `syncExplicitFeedback()` réaligne les scores quand un 👍/👎 arrive après l'analyse.
  - `gaps.ts` : croise les questions ratées avec le registre `notion_knowledge` et l'arbre live 🧭 DATABASE → gaps, pages à enrichir, pages à créer, quick wins.
  - `stats.ts` : agrégats déterministes (aucun LLM), partagés par la page, le rapport et le recap.
  - `slack-recap.ts` : rendu et envoi du recap hebdo (mode test / prod via `RAG_INSIGHTS_SLACK_MODE`).
  - `run.ts` : orchestration collect → analyze → gaps → Slack, avec état dans `rag_insights_meta`.
- **[ideas/](lib/ideas/)** — Boîte à idées. `types.ts` (bornes + type `Idea`, **sans aucun import** : le composant client du dashboard le charge, il ne doit pas entraîner `lib/db` et la service role key dans le bundle navigateur) et `read.ts` (`listIdeas()`, auteur joint côté application plutôt que par embed PostgREST) et `notify.ts` (DM Slack privé à chaque dépôt).

### Guides (prompts système)
- **[guides/bot.ts](lib/guides/bot.ts)** — `DEFAULT_BOT_GUIDE` (routing CRM / général / veille, liste outils, canaux Slack, équipe).
- **[guides/briefing.ts](lib/guides/briefing.ts)** — Préparation pre-meeting concise.
- **[guides/prospection.ts](lib/guides/prospection.ts)** — 5 règles prospection B2B.
- **[guides/sales-coach.ts](lib/guides/sales-coach.ts)** — Types meeting + scoring + tool use.

### Sales Coach
- **[sales-coach/run-analysis.ts](lib/sales-coach/run-analysis.ts)** — Orchestre l'analyse d'un meeting Claap.
- **[sales-coach/slack.ts](lib/sales-coach/slack.ts)** — Post des résultats sur Slack.
- **[sales-coach/talk-ratio.ts](lib/sales-coach/talk-ratio.ts)** — % de parole interne vs externe.
- **[sales-coach/language.ts](lib/sales-coach/language.ts)** - Langue de sortie décidée sur le transcript, imposée et vérifiée.
- **[sales-coach/internal-meeting.ts](lib/sales-coach/internal-meeting.ts)** - Juge strict "meeting interne" (webhook Claap).

### Design & hooks
- **[design/tokens.ts](lib/design/tokens.ts)** — Palette + spacing (miroir CSS vars).
- **hooks/** — Wrappers SWR : `use-deals`, `use-marketing`, `use-sales-coach`, `use-enrichment`, `use-calendar-events`, `use-gmail-status`, `use-gmail-threads`, `use-outreach-counts`, `use-user-me`, `use-watchlist`, `use-watchlist-company`.

---

## 9. Schéma base de données Supabase

> Toute modification se fait via les migrations dans [supabase/migrations/](supabase/migrations/), appliquées manuellement via le SQL Editor.
>
> **À appliquer** : [`add_users_sales_roles_2026_07_29.sql`](supabase/migrations/add_users_sales_roles_2026_07_29.sql) ajoute `users.sales_roles`. Le code tolère son absence (les rôles sont alors vides, rien ne casse), mais la page `/dashboard` n'affichera aucun bloc de revenu tant qu'elle n'est pas passée.

### Tables de base (users, auth, conversations, intégrations)

```sql
CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  clerk_id TEXT UNIQUE NOT NULL,
  email TEXT UNIQUE NOT NULL,
  name TEXT,
  is_admin BOOLEAN NOT NULL DEFAULT FALSE,
  is_sales BOOLEAN NOT NULL DEFAULT FALSE,  -- reçoit le deal digest par AE (toggle admin)
  user_prompt TEXT,                          -- prompt système perso (chat)
  prospection_guide TEXT,                    -- guides persos (override des défauts)
  briefing_guide TEXT,
  model_preferences JSONB,                   -- override perso des modèles par feature
  email_signature JSONB,                     -- signature perso ajoutée aux mails de prospection (voir lib/email/signature.ts)
  hubspot_owner_id TEXT,                     -- résolu à la 1ère connexion (match email owners HubSpot)
  slack_user_id TEXT,                        -- résolu à la 1ère connexion (Slack lookupByEmail)
  slack_display_name TEXT,                   -- résolu à la 1ère connexion (Slack users.info)
  mappings_resolved_at TIMESTAMPTZ,          -- garde d'idempotence de l'auto-onboarding
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Onboarding (lib/onboarding/resolve-mappings.ts) : à la 1ère connexion, on
-- résout best-effort hubspot_owner_id + slack_user_id + slack_display_name à
-- partir de l'email. Si l'email Clerk ≠ email HubSpot/Slack, ces champs restent
-- NULL → l'utilisateur les corrige dans /settings. is_sales n'est JAMAIS
-- auto-rempli (toujours false par défaut, à cocher dans /admin).

CREATE TABLE user_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  service TEXT NOT NULL,
  encrypted_key TEXT NOT NULL,
  iv TEXT NOT NULL,
  auth_tag TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE(user_id, service)
);

CREATE TABLE user_integrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,   -- gmail | calendar | drive | ga4 | search_console
  encrypted_refresh TEXT,
  refresh_iv TEXT,
  refresh_auth_tag TEXT,
  access_token TEXT,
  token_expiry TIMESTAMPTZ,
  connected BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE(user_id, provider)
);

CREATE TABLE usage_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  feature TEXT,                 -- clé décrite dans lib/usage/catalog.ts
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,   -- migration usage_logs_cache_tokens.sql (2026-12-04)
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- user_id nullable depuis usage_logs_allow_null_user.sql (appels système : crons, webhooks)

CREATE TABLE conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  api_history JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE guide_defaults (
  key TEXT PRIMARY KEY,         -- 'bot' | 'prospection' | 'briefing' | 'sales-coach' | 'model_preferences' | 'target_companies' | ...
  content TEXT NOT NULL
);

-- Boîte à idées du dashboard, lue dans /admin/ideas.
-- Volontairement minimal : ni statut ni vote (voir section 1, Admin).
CREATE TABLE ideas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,  -- compte supprimé = idées supprimées
  content TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

### Deals, briefings, veille concurrentielle

```sql
CREATE TABLE deal_scores (
  deal_id TEXT PRIMARY KEY,
  score JSONB NOT NULL,
  reasoning TEXT,
  next_action TEXT,
  scored_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE meeting_briefings (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  event_title TEXT,
  attendee_emails TEXT[],
  raw_data JSONB,
  briefing JSONB,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, event_id)
);

```

### Leads & marketing

```sql
-- Mirror Slack #1a-new-incoming-leads
CREATE TABLE leads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slack_ts TEXT UNIQUE NOT NULL,
  author TEXT,
  text TEXT,
  files JSONB,
  posted_at TIMESTAMPTZ,
  validation_status TEXT DEFAULT 'pending', -- pending | validated | rejected
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Analyse + matching HubSpot
CREATE TABLE lead_analyses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id UUID REFERENCES leads(id) ON DELETE CASCADE,
  extracted_email TEXT,
  extracted_name TEXT,
  extracted_company TEXT,
  hubspot_contact_id TEXT,
  hubspot_deal_id TEXT,
  deal_snapshot JSONB,
  time_to_close INTERVAL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE marketing_keyword_relevance (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  keyword TEXT NOT NULL,
  relevance_score TEXT,     -- relevant | partial | irrelevant
  category TEXT,
  context_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE marketing_content_analysis ( user_id, analysis JSONB, ... );
CREATE TABLE marketing_content_recommendations (
  id, user_id, topic, target_keyword, estimated_traffic,
  status,  -- recommended | drafted | published | rejected
  ...
);
CREATE TABLE marketing_content_drafts (
  id, user_id, recommendation_id,
  content JSONB,             -- { fr, en }
  wordpress_format JSONB
);
CREATE TABLE marketing_competitors (user_id, name, domain);
CREATE TABLE marketing_events (
  user_id, event_type    -- salon | linkedin_pro | linkedin_perso | nurturing_campaign
);
```

### Prospecting v2

Migration [supabase/migrations/prospecting_v2.sql](supabase/migrations/prospecting_v2.sql) (idempotente). Types : [lib/prospecting/types.ts](lib/prospecting/types.ts).

| Table | Rôle |
|---|---|
| `prospecting_personas` | Cibles (targeting = presets Apollo, messaging = pains, value props, proof points sourcés, insights, objections). Seed au 1er chargement. |
| `prospecting_knowledge` | Snapshot des pages Notion / packs RAG utilisés par l'IA. |
| `prospecting_templates` | Séquences sauvegardées par les users (les templates système sont en code). |
| `prospecting_mailboxes` | Boîte d'envoi par user : provider (`gmail` / `gmail_sender`), fuseau, limite quotidienne (max 100), statut, curseur Gmail History, lease du tick. |
| `prospecting_campaigns` | Campagnes (persona, objectif, langue, statut, `settings` JSONB normalisé par `normalizeSettings`). `kind` : `sequence` (campagne) ou `quick` (lot Quick email, caché de la liste). |
| `prospecting_steps` | Étapes (kind, `delay_days` en jours d'envoi, `thread_mode`, `config`, `version`). |
| `prospecting_contacts` | Registre d'équipe des prospects, dédupliqué (email, username LinkedIn, id Apollo) ; cache `research`. |
| `prospecting_company_research` | Cache de recherche entreprise (TTL 14 j). |
| `prospecting_enrollments` | Prospect x campagne = machine à états. **Index unique partiel : une seule séquence live par contact dans toute l'équipe.** |
| `prospecting_touches` | Exécution d'une étape pour un prospect (message, statut, claim anti double-envoi, ids Gmail + Message-ID, engagement HubSpot). Unique (enrollment, step). |
| `prospecting_replies` | Réponses, auto-réponses, bounces (type, message, attribution au dernier email envoyé). Les colonnes de classification (`category` hors bounces, `summary`, `ai`, `classified_at`) et `handled_*` ne sont pas utilisées : aucune IA ni traitement des réponses. |
| `prospecting_events` | Journal (timeline prospect, reporting). |
| `prospecting_suppressions` | Liste "do not contact" (emails, domaines). |
| `prospecting_jobs` | Jobs background (generate, research, apollo_reveal, linkedin_resolve). |
| vues `prospecting_campaign_stats`, `prospecting_step_stats` | Agrégats du reporting. |

Legacy en lecture seule : `mass_campaigns`, `mass_campaign_emails` (anciennes campagnes Mass Prospection).

### Sales Coach

```sql
CREATE TABLE sales_coach_analyses (
  id UUID PRIMARY KEY,
  user_id UUID REFERENCES users(id),
  claap_recording_id TEXT,
  hubspot_deal_id TEXT,
  transcript TEXT,
  score_global INTEGER,
  analysis JSONB,
  status TEXT,            -- pending | analyzing | done | error
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE sales_coach_participants ( ... );
```

`sales_coach_analyses` porte aussi les colonnes `meeting_recap JSONB`, `meeting_recap_slack_sent_at TIMESTAMPTZ`, `audience TEXT` (`client` | `prospect`) qui pilotent le recap Slack post-meeting.

### Listes d'enrichissement & comptes cibles

```sql
-- Listes de prospects (builder Watch List > Lists, push HubSpot).
CREATE TABLE enrichment_lists (user_id, name, source, results JSONB, criteria JSONB, ...);

-- Concurrents LinkedIn (onglet Marketing > LinkedIn + admin competitor-*).
CREATE TABLE linkedin_competitor_profiles (username, competitor_name, role_type);  -- AE | AM | BDR | SDR
CREATE TABLE linkedin_posts_cache (post_url UNIQUE, author, company_match, is_processed);

-- SUPPRIMÉES (refonte intel/linkedin/radar + Market Intel) :
--   market_signals, intel_agent_runs, intel_agent_run_logs (Market Intel)
--   linkedin_monitored_profiles, netrows_search_jobs, netrows_events_processed (Radar / recherche LinkedIn legacy)
--   users.alert_config, scope_companies.radar_* (colonnes)
-- cf migrations drop_market_intel_*.sql et drop_linkedin_monitoring_radar.sql.
```

### Watch List & comptes cibles

```sql
-- Comptes cibles (entreprises monitorées). Source de vérité pour /watchlist
-- et pour le ciblage ICP côté agents.
CREATE TABLE scope_companies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  domain TEXT,
  country TEXT,
  size_bucket TEXT,
  sales_rep TEXT,
  sector TEXT,                            -- ajouté via migration
  current_coaching_platform TEXT,         -- ajouté via migration (concurrent ou complément)
  hubspot_company_id TEXT,                -- résolu en lazy depuis la Watch List
  hubspot_resolved_at TIMESTAMPTZ,
  linkedin_username TEXT,                 -- cache slug LinkedIn pour getCompanyPosts
  linkedin_radar JSONB,                   -- DEPRECATED (drop migration livrée)
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Briefs générés à la demande pour la page détail Watch List.
-- 1 row par (scope_company_id, kind). Lock applicatif 5 min sur `status='running'`.
CREATE TABLE watchlist_company_briefs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_company_id UUID REFERENCES scope_companies(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('ae_analysis', 'news')),
  status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'running', 'ok', 'error')),
  content JSONB,
  error TEXT,
  model TEXT,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  triggered_by_user_id UUID,
  UNIQUE (scope_company_id, kind)
);
```

### Signals (`/signals`)

```sql
-- Feed de signaux de marché. Une ligne = un fait + LE lead à qui écrire :
-- sans lead joignable, le signal n'est jamais inséré (cf. lib/signals/enrich-lead.ts).
CREATE TABLE prospect_signals (
  id UUID PRIMARY KEY,
  scope_company_id UUID REFERENCES scope_companies(id) ON DELETE CASCADE,  -- non nul = compte déjà suivi
  feed TEXT CHECK (feed IN ('watchlist','discovery')),
  company_name TEXT NOT NULL,
  company_domain TEXT,                    -- résolu à l'enrichissement, base de l'email deviné
  signal_type TEXT,                       -- funding | hiring | nomination | expansion | restructuring | content | job_change | linkedin_post
  source TEXT,                            -- brightdata_serp | brightdata_linkedin
  title TEXT NOT NULL,
  url TEXT,
  summary TEXT,
  why_relevant TEXT,
  suggested_action TEXT,                  -- angle d'accroche, affiché sur la carte ET injecté dans la rédaction
  payload JSONB,                          -- { author: { name, linkedin } } pour les posts LinkedIn
  score INTEGER NOT NULL DEFAULT 0,
  score_breakdown JSONB,                  -- sous-scores du modèle (sert au recalibrage du seuil)
  query_id TEXT,                          -- requête de queries.ts qui a produit le signal (rendement)
  domain_via TEXT,                        -- étage ayant fourni le domaine (hubspot_scope, hubspot_name, article_host, serp)
  dedupe_key TEXT NOT NULL UNIQUE,        -- URL canonique
  content_key TEXT,                       -- empreinte sémantique (même fait, 2 URLs)
  status TEXT DEFAULT 'new',              -- new | actioned | dismissed | snoozed | expired | deleted
  snooze_until TIMESTAMPTZ,
  actioned_at TIMESTAMPTZ,
  dismissed_at TIMESTAMPTZ,
  draft_subject TEXT, draft_body TEXT, draft_recipient JSONB,
  -- Lead : la raison d'être de la ligne
  lead_first_name TEXT, lead_last_name TEXT, lead_full_name TEXT,
  lead_title TEXT, lead_linkedin TEXT,
  lead_apollo_id TEXT,                    -- permet le reveal (1 crédit) au clic
  lead_email TEXT,
  lead_email_source TEXT,                 -- crm | pattern | guess | pending_reveal | apollo
  lead_source TEXT,                       -- post_author | nominee | crm | apollo_icp
  lead_revealed_at TIMESTAMPTZ,           -- non nul = crédit déjà dépensé, ne pas repayer
  created_by UUID, signal_date TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);
-- DEPRECATED, plus écrits : category (duplicat de signal_type), company_linkedin.
```

### Outreach log

```sql
-- Trace tous les emails envoyés depuis CoachelloHQ (prospection 1-to-1 + mass-prospection).
-- Alimente le badge "X échanges" dans les UIs de sélection (radar, mass-prospection, prospecting).
CREATE TABLE outreach_log (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     TEXT NOT NULL,
  email       TEXT NOT NULL,
  email_lower TEXT GENERATED ALWAYS AS (LOWER(email)) STORED,
  hubspot_id  TEXT,
  source      TEXT NOT NULL,             -- 'prospecting' | 'prospecting_quick' | 'watchlist' | legacy 'mass_prospection' / 'prospection'
  source_id   UUID,
  subject     TEXT,
  sent_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

### RAG Insights (`/admin/rag`)

```sql
-- Feedback explicite sous une réponse du chat web (une row chat_jobs = un tour).
ALTER TABLE chat_jobs ADD COLUMN feedback TEXT;          -- 'up' | 'down'
ALTER TABLE chat_jobs ADD COLUMN feedback_at TIMESTAMPTZ;

-- Un tour (question -> réponse) jugé par Claude. L'UNIQUE fait le cache :
-- un tour n'est jamais réanalysé, donc relancer le refresh ne coûte rien.
CREATE TABLE rag_question_analyses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source TEXT NOT NULL,                   -- 'web' | 'slack'
  source_id TEXT NOT NULL,                -- chat_jobs.id | slack_chat_threads.id
  turn_index INT NOT NULL DEFAULT 0,
  user_id TEXT, asked_at TIMESTAMPTZ NOT NULL,
  question TEXT NOT NULL, answer_excerpt TEXT,
  answer_summary TEXT, issue TEXT,        -- résumé de la réponse / ce qui ne va pas
  category TEXT, is_knowledge BOOLEAN NOT NULL DEFAULT false,
  used_notion BOOLEAN NOT NULL DEFAULT false,
  notion_pages JSONB NOT NULL DEFAULT '[]'::jsonb,
  guides_loaded JSONB NOT NULL DEFAULT '[]'::jsonb,
  verdict TEXT,                           -- answered | partial | missing_info | wrong | off_scope
  satisfaction SMALLINT,                  -- 0-100
  satisfaction_basis TEXT,                -- explicit (👍/👎) | inferred (juge)
  gap_summary TEXT, reasoning TEXT,
  model TEXT, analyzed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source, source_id, turn_index)
);

-- Rapport de trous Notion sur une fenêtre : { gaps[], new_pages[], quick_wins[], stats }
CREATE TABLE rag_gap_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  period_start TIMESTAMPTZ NOT NULL, period_end TIMESTAMPTZ NOT NULL,
  payload JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  slack_sent_at TIMESTAMPTZ, slack_recipients TEXT
);

-- Meta singleton : état du dernier run (idle | running | done | error).
CREATE TABLE rag_insights_meta (id INT PRIMARY KEY DEFAULT 1, status TEXT NOT NULL DEFAULT 'idle', ...);
```

### Pot d'équipe (`/pot`)

Migration : [team_pot.sql](supabase/migrations/team_pot.sql).
- `team_pot_milestones` (`level` PK, `bonus`, `reached_at`, `total_at_reach`, `crossed_by` JSONB) : paliers figés à la première détection.
- `team_pot_snapshots` (`day` PK en heure de Paris, `total`, `pot`, `payload` JSONB = état complet `PotState`, `synced_at`) : écrasé à chaque synchro du jour.
- `team_pot_messages` (`key` PK `<mode>:milestone:<level>` / `<mode>:weekly:<date>` / `<mode>:final`, `slack_ts`, `payload`, `sent_at`) : idempotence des envois ; le `payload` d'un récap du mercredi sert de base au suivant.

### Agents (`/agents`)

Migration : [agents.sql](supabase/migrations/agents.sql).

```sql
CREATE TABLE agents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT, emoji TEXT, color TEXT, tagline TEXT,
  request TEXT NOT NULL,             -- demande d'origine en langage naturel
  must_include TEXT,                 -- "le message doit contenir" (optionnel)
  instructions TEXT, template TEXT,  -- écrits par le designer IA, éditables
  sources TEXT[],                    -- clés de lib/agents/sources.ts
  language TEXT,                     -- en | fr
  schedule JSONB,                    -- { frequency, days, dayOfMonth, time, timezone }
  destination JSONB,                 -- { type: "dm" } | { type: "channel", channelId, channelName }
                                     -- | { type: "audience", groups[], include[], exclude[], personalize }
  skip_when_empty BOOLEAN,
  status TEXT,                       -- draft | active | paused
  design_status TEXT, design_error TEXT, design_notes JSONB, -- hypothèses + raison de chaque source
  next_run_at TIMESTAMPTZ,           -- NULL si non actif ; lu par le dispatcher
  last_run_at TIMESTAMPTZ, last_run_status TEXT, last_delivered_at TIMESTAMPTZ, run_count INT,
  created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ
);

CREATE TABLE agent_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id UUID NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT,                         -- scheduled | manual | preview
  status TEXT,                       -- queued | running | success | skipped | error
  deliver BOOLEAN,                   -- false = aperçu
  output TEXT, error TEXT,
  tool_steps JSONB, sources JSONB,   -- progression affichée en direct dans l'éditeur
  slack_channel TEXT, slack_ts TEXT, slack_permalink TEXT, delivered_at TIMESTAMPTZ,
  model TEXT, input_tokens INT, output_tokens INT, cost_usd NUMERIC,
  started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ, created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,            -- heartbeat
  run_as_user_id UUID,               -- run pour un collègue (abonné, Try it now, membre d'une audience)
  batch_id UUID, recap_line TEXT,    -- envoi groupé : lot + ligne du récap créateur
  deliveries JSONB                   -- envoi identique : [{ user_id, ok, error, permalink }]
);

CREATE TABLE agent_batches (         -- un envoi à un groupe (agents_audience.sql)
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id UUID NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  kind TEXT,                         -- scheduled | manual
  personalized BOOLEAN, recipients INT,
  recap_sent_at TIMESTAMPTZ,         -- posé une seule fois (UPDATE conditionnel) quand le récap part
  created_at TIMESTAMPTZ
);
```

Migrations complètes : [supabase/migrations/](supabase/migrations/).

---

## 10. Cron jobs & fonctions planifiées

Implémentées en tant que **Netlify Scheduled / Background Functions** dans [netlify/functions/](netlify/functions/). Les Background Functions ont jusqu'à 15 min d'exécution (vs ~26s pour les API routes sync sur le plan Pro), elles sont déclenchées par les API routes via `fetch(`/.netlify/functions/<name>`)` avec header `X-Internal-Secret`.

### Scheduled (cron)

| Fonction | Schedule | Endpoint / action | Auth | Rôle |
|----------|----------|-------------------|------|------|
| `lead-orphan-alerts-background.mts` | `0 9 * * *` (tous les jours 9h UTC) | `POST /api/marketing/leads/orphan-alerts` | `X-Cron-Secret` | Alerte Slack sur les leads non traités. |
| `lead-proposals-scheduled.mts` | `*/15 * * * *` | appel direct de `runLeadMaintenance` | — | Validation des leads dans le fil : relances, rattrapage des posts de #1a manqués, lecture de secours des fils, rappel à Quentin à 24 h. Rien si `lead_slack_validation = off`. |
| `score-deals-background.mts` | `0 22 1,15 * *` (1er et 15, 22h UTC) | `submitScoringBatch` ([lib/deals/score-batch.ts](lib/deals/score-batch.ts)) | — | **Scoring de masse par la Batch API** (depuis le 2026-11-30, -50 %) : choisit les deals ouverts hors nurture qui ont bougé depuis leur dernier score (jamais scoré ou sans KUNA, ancien score v1 sur une carte non synchronisée, activité HubSpot ou changement d'étape après le score, score de plus de 30 jours) et envoie un seul lot. Aucun appel IA ici, quelques minutes. Rien si `scoring_cron = skip`. |
| `score-deals-results-scheduled.mts` | `*/15 * * * *` | `score-deals-results-background` → `processScoringBatch` | `X-Internal-Secret` | Tant qu'un lot attend (état dans `guide_defaults.deals_scoring_batch`), lit ses résultats une fois terminé et les persiste comme "Score all" (une carte synchronisée garde son score). Log d'usage `deals_score_batch`, compté à moitié prix dans `/admin/logs`. |
| `closed-lost-alerts-scheduled.mts` | `*/10 * * * *` | `runLostAlerts` ([lib/deals/lost-alert.ts](lib/deals/lost-alert.ts)) | — | Message dans #15-closed-lost pour chaque nouveau deal perdu. Aucune IA. Rien si `deal_lost_post = off`. |
| `pipeline-review-scheduled.mts` | `0,30 7-9 * * 1-5` (fenêtre 9h-11h Paris vérifiée en code) | `pipeline-review-background` → `sendPipelineReviews` | `X-Internal-Secret` | **Pipeline review** des AE, premier jour ouvré après la lecture du lot de scoring. Rien si `pipeline_review = off`. |
| `sales-coach-recover-stuck-scheduled.mts` | `*/10 * * * *` (toutes les 10 min) | `POST /api/sales-coach/recover-stuck` | `X-Cron-Secret` | Récupère les analyses Claap bloquées en `analyzing` depuis trop longtemps. |
| `sales-coach-meeting-sweep-scheduled.mts` | `0 5 * * *` (chaque jour, 5h UTC) | `sales-coach-no-deal-background` (kind `sweep`) | `x-internal-secret` | **Balayage des meetings sans carte** (30 jours, exact, sans IA ni message) : rattrape les cartes créées après le meeting ; analyse silencieuse au-delà de 7 jours ([lib/sales-coach/no-deal.ts](lib/sales-coach/no-deal.ts)). |
| `meeting-coverage-scheduled.mts` | `0 7 * * 1` (lundi, 7h UTC) | `meeting-coverage-background` | `x-internal-secret` | **Récap "Weekly meeting coverage"** en DM à Arthur ([lib/sales-coach/coverage.ts](lib/sales-coach/coverage.ts)) : meetings sans carte, meetings sur une carte perdue, R1 passés sans meeting Claap, analyses à relancer. Aucun appel LLM. |
| `clients-weekly-refresh-scheduled.mts` | `0 4 * * 1` (lundi, 4h UTC) | `clients-weekly-refresh-background` | `X-Internal-Secret` | Sync billing en lot puis un refresh par client (Claap, HubSpot, Slack, news, fields, Next actions). |
| `ae-activity-refresh-scheduled.mts` | `0 6 * * *` (tous les jours 6h UTC) | `POST /.netlify/functions/ae-activity-refresh-background` | `Bearer CRON_SECRET` | Recalcule le dashboard **AE Sales Activity** (activité HubSpot + revenu Sheet + Claap + Slack + note Claap mensuelle) pour tous les reps sales. **Aucun appel LLM** : tout est recalculé à chaque passage depuis les sources. Aussi déclenchable via le bouton "Refresh" (`X-Internal-Secret`), ou pour **un seul rep** via `{ ownerIds: [...] }` depuis `/api/me/dashboard/refresh`. |
| `rag-insights-scheduled.mts` | `0 7 * * 1` (tous les lundis 7h UTC) | `POST /.netlify/functions/rag-insights-background` | `Bearer CRON_SECRET` | Analyse les nouveaux tours de CoachelloAI (**RAG Insights**), reconstruit le rapport de trous Notion et envoie le **recap Slack hebdo** (DM Arthur en test, + `RAG_INSIGHTS_RECIPIENTS` en prod). Aussi déclenchable via les boutons "Refresh analysis" / "Send Slack recap" de `/admin/rag` (`X-Internal-Secret`). |
| `usage-report-scheduled.mts` | `0 7 1 * *` (le 1er du mois, 7h UTC) | `POST /api/usage/monthly-report` | `Bearer CRON_SECRET` | **Bilan mensuel du coût de l'IA** ([lib/usage/monthly-slack.ts](lib/usage/monthly-slack.ts)) : DM Slack à Arthur avec le coût du mois précédent par feature, par appel et par personne. Aucun appel LLM. |
| `team-pot-sync-scheduled.mts` | `0 7-19 * * *` (toutes les heures, 8h-20h Paris) | `POST /api/team-pot/sync` | `Bearer CRON_SECRET` | **Pot d'équipe** ([lib/team-pot/sync.ts](lib/team-pot/sync.ts)) : relit l'onglet Factures, fige les paliers de 50k franchis et les annonce dans #office-life, récap le mercredi dès 11h, clôture le 31/12 à 20h. Inactif après le 31/12. Aucun appel LLM. |
| `signals-sweep-scheduled.mts` | `0 5 * * *` (tous les jours 5h UTC) | `POST /.netlify/functions/signals-sweep-background` | `Bearer CRON_SECRET` | Sweep **Signals** : scan marché global, scoring Claude, dédup, recherche d'un lead joignable, insert des 10 meilleurs, rétention 14 j. |
| `marketing-posts-scrape-scheduled.mts` | `0 6 * * 1` (tous les lundis 6h UTC) | `POST /.netlify/functions/marketing-posts-scrape-background` | `Bearer CRON_SECRET` | Scrape les posts LinkedIn des sources `LINKEDIN_OWN_POST_SOURCES` (dataset Bright Data, poll 6 min). |
| `agents-dispatch-scheduled.mts` | `*/10 * * * *` (toutes les 10 min) | `dispatchDueAgents` ([lib/agents/dispatch.ts](lib/agents/dispatch.ts)) puis `agents-run-background` par agent échu | `X-Internal-Secret` | **Agents** : lance les agents actifs dont `next_run_at` est passé (réservation du créneau par UPDATE conditionnel), clôt les runs et designs bloqués depuis plus de 20 min. |
| `prospecting-tick-scheduled.mts` | `*/10 * * * *` (toutes les 10 min) | `POST /.netlify/functions/prospecting-tick-background` | `Bearer CRON_SECRET` | **Prospecting** ([lib/prospecting/engine/tick.ts](lib/prospecting/engine/tick.ts)) : pour chaque boîte d'envoi (lease conditionnel, 4 en parallèle, budget 11 min) : récupération des envois bloqués (vérification dans Envoyés, jamais de renvoi aveugle), synchro des réponses / bounces (Gmail History ; une réponse = séquence arrêtée + DM Slack, sans IA), puis envoi des étapes dues dans la fenêtre et les quotas, création des tâches manuelles. `PROSPECTING_SEND_MODE=off` : rien ne part (tâches et synchro continuent). |

#### Ce que le sweep Signals a coûté avant la refonte (juillet 2026)

À garder en tête avant de rebrancher une source : le sweep coûtait **5,56 $/jour**, dont 5,10 $ pour les **datasets LinkedIn** (3,4k lignes facturées/jour). Deux causes cumulées : aucune borne `limit_per_input` sur les découvertes (Bright Data remontait et facturait tout ce que LinkedIn expose, alors que le code n'en gardait que 8-10), et un `collectAndWait` qui n'attend que 20-25 s là où une découverte LinkedIn met plusieurs minutes (le snapshot est payé, le résultat jeté). Bilan sur toute la vie de la feature : **4 signaux sur 529** venaient de cette source.

Depuis : `limit_per_input` (10) sur toutes les découvertes LinkedIn ([lib/brightdata/dataset.ts](lib/brightdata/dataset.ts)), et les datasets ne sont plus appelés par le sweep du tout. Coût actuel : **~0,11 $/jour**.

#### Pipeline review des AE (`lib/deals/pipeline-review.ts`, `lib/deals/pipeline-review-send.ts`)

Message Slack **privé** à chaque AE deux fois par mois, refondu le 2026-12-03 pour les deux pipelines. Remplace l'ancien "deal review" (Hot / At risk / Going cold, pipeline Sales seul) et le récap public de #11-everything-prospects, **supprimé** (les chiffres de chaque commercial ne sont plus affichés devant l'équipe). Le nom évite la confusion avec l'écran admin "Deal Review".

- **Quand** : 9h (Paris), premier jour ouvré après la lecture du lot de scoring du 1er et du 15. Pas de rattrapage les jours suivants : allumer le réglage en milieu de quinzaine n'envoie pas une vieille revue.
- **À qui** : users porteurs du rôle `ae` et reliés à un owner HubSpot. Réglage `pipeline_review` : `off` (défaut), `test` (tout chez Arthur), `on`. Aucune variable Netlify.
- **Périmètre** : cartes ouvertes de Prospection et Sales, hors To nurture, TEST et DEMO.
- **Contenu** : résumé (cartes par colonne HubSpot, montant Sales, niveaux de score montés ou descendus depuis le scoring précédent, critère BANT qui manque le plus, cartes sans score), puis 3 rubriques de 3 deals au plus, un deal une seule fois :
  - *In Sales, but not solid yet* : pipeline Sales, score sous 60, critères sans aucune information du prospect ;
  - *Close to the next column* : Prospection, 10 points ou moins de la colonne suivante (hors RFP et Forced move, que le workflow ne déplace pas) ;
  - *No contact for 30+ days* : dernier contact HubSpot de 30 jours ou plus et aucune activité planifiée (avant la tâche HubSpot de Gaëlle à 60 jours). Prioritaire sur les deux autres.
- ⚠ **Conventions** : tri par score, pas par montant (beaucoup de montants sont les 20 000 € par défaut) ; "rien de planifié" seul n'est pas une rubrique (plusieurs AE ne saisissent aucune activité) ; un score d'avant le BANT compte comme "not scored" ; R1 scheduled est compté mais jamais listé ; les niveaux viennent de `deal_score_history` (premier lot : 01/12/2026), donc la ligne "Since ..." apparaît à partir du 16/12.
- **IA** : une phrase d'action par deal, en anglais, depuis le Next move. Refusée en code si elle dépasse 14 mots ou contient une date ou un délai (`cleanAction`), redemandée une fois, sinon phrase de secours.
- **Idempotence** : `deal_ae_digest_log` (table inchangée), `(owner_id, run_date)` réservé avant l'envoi, `run_date` = jour de lecture du lot ; en test, `owner_id = test:<id>`. Tout échec est signalé à Arthur en DM.
- **CoachelloAI et agents** : `get_pipeline_review`, même calcul.
- **Banc** : `scripts/test-pipeline-review.mts` (aperçu sans envoi ; `--check` ; `--send` = messages de test à Arthur).

#### Alerte Closed lost (`lib/deals/lost-alert.ts`)

Un message dans **#15-closed-lost** à chaque deal qui passe en Closed lost, en Prospection et en Sales (demande de Quentin, 2026-12-03) : nom, owner, pipeline, raison (Closed Lost Reason (Category)), raison détaillée si saisie, reactivable, date de réactivation, lien HubSpot.

- Réglage `deal_lost_post` : `off` (défaut), `test` (tout chez Arthur), `on`. Canal #15-closed-lost (`C0CNNJPVCJK`, public, CoachelloAI membre).
- **Nouvelles pertes seulement** : rien d'antérieur au dernier changement du réglage.
- Pas de message pour la raison "Duplicate or error". Cartes TEST et DEMO : DM d'Arthur.
- Balayage toutes les 10 min, 5 min d'attente après le déplacement ; sans raison saisie, une heure. Plus de 8 pertes d'un coup : un seul message groupé. Échec : réessai à chaque passage, DM à Arthur une fois par jour.
- **Ligne CoachelloAI** (une seule, très courte, en anglais) : pourquoi le deal est perdu, puis s'il est réactivable et comment. Reprise du champ `summary` de l'analyse de la fiche deal (`deal_loss_analyses`). **Rien d'inventé** : chaque affirmation vient avec un extrait mot pour mot des échanges, vérifié en code (`proveInExchanges`, hors en-tête et scoring) ; extrait introuvable = redemandé une fois, puis affirmation retirée. Sans preuve : "Reason not proven by our exchanges" et la date du dernier signe du prospect (comptée en code).
- Réglage `loss_auto_analysis` : `on` = analyse lancée toute seule dès que la raison est connue (fonction de fond du bouton "Analyze the loss"), le message l'attend 30 min au plus ; `off` = seulement si elle existe déjà. Jamais sur un message groupé ni une carte TEST / DEMO. La date de perte de l'analyse vient désormais de l'entrée dans l'étape actuelle, valable dans les deux pipelines.
- **Migration** : jusqu'au 6/12, un deal qui passe directement de To nurture à Closed lost n'est pas annoncé (environ 100 deals vidés par Gaëlle) ; ensuite il l'est (c'est le chemin de la moitié des pertes).
- État dans `guide_defaults.deal_lost_alerts` (pas de table, pas de migration). Aucune écriture HubSpot.
- CoachelloAI et agents : `get_closed_lost_deals` (même lecture). Banc : `scripts/test-lost-alert.mts` (n'envoie rien).

### Background (sans schedule, déclenchées à la demande)

| Fonction | Déclencheur | Auth | Rôle |
|----------|-------------|------|------|
| `sales-coach-analyze-background.mts` | Webhook Claap (`/api/webhooks/claap`) | `X-Internal-Secret` | Analyse asynchrone d'un meeting + recap Slack. |
| `deals-analyze-background.mts` | `/api/deals/analyze` | `X-Internal-Secret` | Analyse approfondie d'un deal (offload depuis l'UI). |
| `deals-rescore-background.mts` | `/api/deals/score` (bouton Rescore) | `X-Internal-Secret` | Rescore d'un deal (KUNA + BANT) : job `deal_rescore_jobs`, pollé par la fiche. |
| `deals-loss-analyze-background.mts` | `/api/deals/loss-analysis` | `X-Internal-Secret` | Analyse de perte d'un deal closed lost (au clic, jamais en cron). |
| `clients-enrich-background.mts` | Webhook HubSpot closed-won / bouton manuel | `X-Internal-Secret` | Enrichissement initial d'une fiche client (Claude). |
| `deal-created-background.mts` | Webhook HubSpot `deal.creation`, balayage de `meeting-announcements-scheduled` | `X-Internal-Secret` | Carte créée à la main dans HubSpot : lecture, filtres, message dans #1y-new-meetings, annonce #1y close, lead relié ([lib/meetings/new-cards/](lib/meetings/new-cards/)). |
| `lead-proposal-background.mts` | Route des événements Slack (#1a), balayage de `lead-proposals-scheduled` | `X-Internal-Secret` | Proposition de lead : ligne `leads`, tri, analyse IA, proposition dans le fil, réponses de Quentin, validation ([lib/leads/slack-flow/](lib/leads/slack-flow/)). |
| `clients-refresh-background.mts` | bouton Refresh, retrait d'un meeting Claap, cron hebdo | `X-Internal-Secret` | Refresh incrémental d'un client (`runClientRefresh`). |
| `clients-weekly-refresh-background.mts` | cron hebdo | `X-Internal-Secret` | Sync billing (1 download) puis fan-out : un `clients-refresh-background` par client, espacés de 5 s (chaque client a son propre budget de 15 min). |
| `clients-prepare-meetings-background.mts` | closed-won (garde-fou meetings) | `X-Internal-Secret` | Prépare la liste de recordings Claap à confirmer. |
| `marketing-generate-content-background.mts` | `/api/marketing/content` (génération drafts) | `X-Internal-Secret` | Génération de drafts FR/EN d'articles WordPress. |
| `lists-push-hubspot-background.mts` | `/api/intel/enrich/lists/[id]/push-hubspot` | `X-Internal-Secret` | Push d'une liste vers HubSpot (création contacts, dédup email). |
| `watchlist-ae-analysis-background.mts` | `/api/watchlist/companies/[id]/briefs/ae-analysis` | `X-Internal-Secret` | Génère le brief AE Analysis d'un compte Watch List. |
| `slack-chat-background.mts` | Coach Slack (mention/message) | `X-Internal-Secret` | Réponse asynchrone du coach Slack. |
| `agents-design-background.mts` | `POST /api/agents`, `POST /api/agents/[id]/design` | `X-Internal-Secret` | Designer IA d'un agent (création ou "Refine with AI"), puis aperçu réel. |
| `agents-run-background.mts` | dispatcher, `POST /api/agents/[id]/run` | `X-Internal-Secret` | Un run d'agent (boucle CoachelloAI + livraison Slack). |
| `prospecting-job-background.mts` | génération IA, recherche, reveal Apollo, résolution LinkedIn (`/api/prospecting/...`) | `Bearer CRON_SECRET` | Jobs Prospecting ([lib/prospecting/jobs/run-job.ts](lib/prospecting/jobs/run-job.ts)), progression dans `prospecting_jobs`, reprise possible. |
| `prospecting-tick-background.mts` | cron ci-dessus, `POST /api/prospecting/admin/tick` | `Bearer CRON_SECRET` | Le tick d'envoi Prospecting. |

**Variables nécessaires** : `URL` (ou `SITE_URL`), `CRON_SECRET`, `INTERNAL_SECRET`.

---

## 11. Webhooks entrants

| Webhook | Endpoint | Sécurité | Rôle |
|---------|----------|----------|------|
| Claap | `POST /api/webhooks/claap` | `CLAAP_WEBHOOK_SECRET` | Nouveau recording → déclenche `sales-coach-analyze-background` (analyse coaching pour prospects + recap Slack structuré pour clients & prospects). |
| HubSpot (closed-won, deal créé) | `POST /api/webhooks/hubspot-closed-won` | signature HubSpot | Deal passé closed-won → crée + enrichit une fiche Client (`clients-enrich-background`). Deal créé (`deal.creation`) → mis en file `hubspot_deal_posts`, message dans #1y-new-meetings (`deal-created-background`, réglage `deal_created_post`). |

---

## 12. Architecture & flux principaux

### Flux agent IA (chat)
```
Frontend → POST /api/chat (SSE streaming)
→ Claude reçoit prompt système (lib/guides/bot.ts) + historique
→ Routing : CRM (HubSpot/Slack/Drive) | général | web (Tavily)
→ Boucle agentic : tool_use → execute → résultat → Claude → ...
→ Stream : { type: "tool" | "text" | "history" | "done" }
→ Sauvegarde conversation + logUsage()
```

### Flux briefing meeting
```
Sélection meeting → POST /api/briefing/gather
→ En parallèle : HubSpot (contacts + deals + scores + engagements) | Gmail | Slack | Tavily
→ Cache 4h dans meeting_briefings
→ POST /api/briefing/synthesize → JSON structuré
→ Affichage 3 panneaux
```

### Flux scoring deals
```
Cron bi-mensuel OU bouton "Rescorer"
→ POST /api/deals/score { dealId }
→ HubSpot : deal + contacts + engagements
→ Claude : 6 dimensions + reasoning + next_action + qualification
→ Upsert deal_scores + logUsage()
```

### Flux Sales Coach
```
Meeting terminé sur Claap
→ Webhook /api/webhooks/claap (HMAC vérifié)
→ Trigger Netlify Function sales-coach-analyze-background (X-Internal-Secret)
→ runSalesCoachAnalysis() : transcript → Claude → score + analyse
→ Insert sales_coach_analyses
→ Post Slack (routing selon SLACK_MODE : test → Arthur DM, prod → participants Coachello du meeting)
```

### Flux leads marketing
```
Slack #1a-new-incoming-leads → lib/slack-leads.ts (sync périodique ou /api/marketing/leads/sync)
→ Insert leads
→ POST /api/marketing/leads/[id]/analyze
→ lib/lead-analysis.ts : extraction LLM + matching HubSpot (fuzzy-match) + snapshot deal
→ Insert lead_analyses
→ Cron quotidien 9h : leads pending ancien → alerte Slack
```

### Flux pipeline review des AE
```
score-deals-results-background (lot de scoring lu)
→ jour ouvré suivant, 9h Paris : pipeline-review-scheduled (pipeline_review = test / on)
→ pipeline-review-background → sendPipelineReviews
→ deals ouverts Prospection + Sales (HubSpot) + deal_scores + deal_score_history
→ par AE : 3 rubriques de 3 deals au plus → phrase d'action (IA) → réservation → DM Slack
```

### Flux enrichissement Client (closed-won)
```
Webhook HubSpot closed-won (/api/webhooks/hubspot-closed-won)
→ création client (status pending) ; si CLIENTS_AUTO_ENRICH ≠ false → enrich auto
→ fetch /.netlify/functions/clients-enrich-background (X-Internal-Secret)
→ loadClientContext (HubSpot + transcripts Claap) → Claude (modèle clé `clients`)
   → fields (30 champs) + coach brief + deal recap + news (Tavily, rankés) en parallèle
→ computeHealth + generateHealthSummary → update clients
→ refresh hebdo (lundi, clients-weekly-refresh) : nouveaux meetings Claap auto, HubSpot, Slack, news, fields (merge manuel/IA), Next actions
```

### Flux Watch List (briefs à la demande)
```
Clic "Régénérer" sur la page détail
→ POST /api/watchlist/companies/[id]/briefs/{ae-analysis|news}
→ Lock applicatif : upsert briefs row status='running' (5 min TTL)
→ ae-analysis : fetch /.netlify/functions/watchlist-ae-analysis-background (X-Internal-Secret)
   news : sync (Bright Data posts + veille marché SERP + Claude)
→ run-ae-analysis.ts : prompt Claude (HubSpot recap + news) + tool emit_ae_analysis
→ finishBriefOk(content) ou finishBriefError(error)
→ UI poll /api/watchlist/companies/[id]/briefs (SWR refresh)
```

### Flux Marketing Overview
```
/marketing → /api/marketing/overview
→ Parallèle : GA4 (KPIs + trafic + sources + devices + pays)
            + Search Console (keywords + trends)
            + WordPress (articles + SEO score wordpress-seo.ts)
            + leads timeline (lead_analyses)
→ Dashboard Recharts
```

### Flux Agents
```
/agents/new → POST /api/agents (brouillon, design_status=designing)
→ agents-design-background : designer IA (structured outputs) → spec + hypothèses
   → crée le run "preview" AVANT de repasser le design à idle (l'éditeur ne cesse jamais de poller)
   → runAgentJob(preview) : boucle CoachelloAI, outils des sources cochées, rien n'est posté
→ /agents/[id] poll GET /api/agents/[id] (1,5 s tant qu'un design ou un run tourne)
→ "Activate" : PATCH status=active → next_run_at = computeNextRun(schedule)

Toutes les 10 min : agents-dispatch-scheduled → dispatchDueAgents
→ agents actifs avec next_run_at <= now → UPDATE conditionnel (réserve le créneau, avance next_run_at)
→ insert agent_runs (scheduled) → agents-run-background → runAgentJob
→ toSlackMrkdwn → chat.postMessage (DM owner ou canal) → stamp run + agent (last_delivered_at)

Agent "Send to a group" : à l'échéance (ou "Send now") → fanOutAudience
→ resolveAudience (users : groupes + include - exclude) → insert agent_batches
→ personnalisé : un run par membre (run_as_user_id, batch_id) | identique : un run owner (batch_id)
→ chaque run : runAgentJob → DM du membre (ou DM de chacun en identique, deliveries)
→ fin du dernier run du lot → maybeSendBatchRecap → DM récap au créateur, une seule fois
```

---

## 13. Lancer en local

```bash
git clone <repo-url>
cd SalesOS
npm install
cp .env.local.example .env.local   # Remplir toutes les valeurs (section 4)
npm run dev                         # → http://localhost:3000
```

> Sans `HUBSPOT_ACCESS_TOKEN`, les pages Deals / Prospection / Briefing ne fonctionneront pas. Sans `ANTHROPIC_API_KEY`, le chat ne fonctionnera pas. Les modules Marketing nécessitent en plus les scopes Google (GA4, Search Console).

---

## 14. Déploiement

```bash
npm run build   # Vérifier que le build passe
git add .
git commit -m "description"
git push origin main
# Netlify déploie automatiquement depuis main
```

**Variables Netlify** : Site settings → Environment variables → toutes les variables de la section 4 (en particulier `CRON_SECRET`, `INTERNAL_SECRET`, `URL`/`SITE_URL`).

**Scheduled functions** : déclarées dans le fichier de chaque fonction via `export const config: Config = { schedule: "..." }`. Pas besoin de configuration séparée dans `netlify.toml` au-delà de `[functions] directory = "netlify/functions"`.

---

## 15. Ajouter un utilisateur

Onboarder un nouveau membre se fait en 2 temps : créer son compte côté Clerk (authentification), puis lui assigner une clé API Claude depuis l'admin CoachelloHQ.

### 1. Créer le compte sur Clerk
1. Se connecter au [dashboard Clerk](https://dashboard.clerk.com) avec le compte `gaspard@coachello.io`.
2. Sélectionner l'application CoachelloHQ (encore nommée CoachelloHQ dans Clerk tant qu'elle n'a pas été renommée), puis ouvrir l'onglet **Users**.
3. Cliquer sur **Add user**, renseigner l'email du nouvel utilisateur et valider.

L'authentification se fait via Google OAuth uniquement. Au tout premier login, `getAuthenticatedUser()` ([lib/auth.ts](lib/auth.ts)) crée automatiquement la row dans la table `users` et tente de résoudre `hubspot_owner_id` + `slack_user_id` + `slack_display_name` à partir de l'email (voir l'onboarding, section 9).

### 2. Assigner une clé API Claude (après le 1er login de l'utilisateur)
Tant que l'utilisateur n'a pas sa propre clé, les features IA retombent sur le fallback global `ANTHROPIC_API_KEY` (ou échouent s'il n'est pas défini). Étapes :

1. Créer une clé API sur la [console Anthropic](https://console.anthropic.com) (**API Keys** > **Create Key**).
2. Dans CoachelloHQ, aller sur `/admin` > **Gestion des utilisateurs**. L'utilisateur doit déjà apparaître dans la liste (donc s'être connecté au moins une fois pour que sa row soit créée).
3. Coller la clé `sk-ant-...` dans le champ dédié et valider. Elle est chiffrée (AES-256-GCM) en DB via `/api/admin/set-key`.

> (optionnel) Cocher le toggle **Sales** sur l'utilisateur s'il doit recevoir le deal digest par AE sur Slack (`users.is_sales`, défaut `false`). Les droits admin (`users.is_admin`) se règlent directement en DB.

---

## 16. Modifier les fonctionnalités

### Changer le modèle IA
Via `/settings` → Préférences de modèle, ou directement dans `guide_defaults` (clé `model_preferences`).

### Ajouter un outil à l'agent IA
1. Créer le module de famille dans [lib/chat/tools/](lib/chat/tools/) : un fichier exportant un `ToolModule` (`defs` + `handlers`). Modèle le plus lisible : [lib/chat/tools/billing.ts](lib/chat/tools/billing.ts). **Les règles d'usage vont dans la `description`** (lue par le modèle au moment exact où il choisit son outil), pas dans un guide. Un handler renvoie toujours une `string` et ne throw jamais : une erreur ou un cas vide se retourne en message lisible et **actionnable** (dire au modèle quoi faire ensuite).
2. L'enregistrer **en fin** de `MODULES` dans [lib/chat/tools/registry.ts](lib/chat/tools/registry.ts) : l'ordre conditionne le préfixe caché Anthropic, insérer au milieu invalide le cache de tous les utilisateurs. Outil réservé aux Agents (pas dans CoachelloAI) : `AGENT_ONLY_MODULES` à la place, et le handler vérifie `ctx.surface === "agent"` (cas de `get_improvement_plan`).
3. Label : une seule entrée `{ emoji, label }` dans [lib/chat/tool-labels.ts](lib/chat/tool-labels.ts), en anglais et sans ponctuation finale. `chatToolLabel` (web) ajoute l'ellipse, `slackToolLabel` (Slack) préfixe l'emoji. Les deux surfaces affichent donc le même libellé.
4. Si l'outil émet une source (`ctx.onSource`) d'un nouveau `kind` : élargir `ChatSource` ([lib/chat/tools/types.ts](lib/chat/tools/types.ts)), puis `logoKeyForTool` / `logoKeyForSourceKind` ([app/_components/tool-logo.tsx](app/_components/tool-logo.tsx)) et `SOURCE_KIND_LABELS` ([app/_components/chat-message.tsx](app/_components/chat-message.tsx)).
5. Arbitrage entre outils (quand privilégier celui-ci plutôt qu'un autre) : dans les descriptions d'abord, et si l'enjeu le mérite dans `coachellohq/socle.md` du repo `Coachello.RAG` (à pousser pour prendre effet, cache 5 min).

### Ajouter une source aux Agents
Un nouvel outil ajouté à un module existant de [lib/chat/tools/](lib/chat/tools/) est disponible pour les agents sans rien faire. Pour une **nouvelle famille** (ex. Google Calendar, absent aujourd'hui) : l'entrée du catalogue dans [lib/agents/sources.ts](lib/agents/sources.ts) (libellé, description lue par le designer IA, logo) et la correspondance source -> module dans `MODULES_BY_SOURCE` de [lib/agents/tools.ts](lib/agents/tools.ts). Un outil qui écrit quelque part (envoi, création) n'a rien à faire dans un agent : la seule sortie d'un agent est son message Slack.

### Rendre une feature IA pilotable depuis l'admin (modèle Claude)
1. Ajouter la feature dans `FEATURES` de [app/admin/_components/model-preferences-admin.tsx](app/admin/_components/model-preferences-admin.tsx) (clé + label + `defaultModel`)
2. Côté code, résoudre le modèle via [lib/models/get-model-preference.ts](lib/models/get-model-preference.ts) : `await getModelPreference("<clé>", <défaut hardcodé>)` à la place du modèle en dur, et passer la valeur au `messages.create` ET au `logUsage`
3. (optionnel) Mapper la/les clé(s) de log feature → clé pref dans `FEATURE_TO_PREF` de [app/admin/logs/_components/usage-tabs.tsx](app/admin/logs/_components/usage-tabs.tsx) pour le catalogue
4. Nouveau modèle : l'ajouter dans `MODEL_PRICES` de [lib/usage/pricing.ts](lib/usage/pricing.ts) (sinon compté au tarif Sonnet 4.6 et signalé dans l'admin et le bilan Slack)

### Ajouter un appel Claude
`logUsage(userId, model, usage.input_tokens, usage.output_tokens, "<clé>")` juste après l'appel (6e argument `{ read: usage.cache_read_input_tokens, write: usage.cache_creation_input_tokens }` si l'appel pose un `cache_control`), puis déclarer `<clé>` dans [lib/usage/catalog.ts](lib/usage/catalog.ts) (feature produit, libellé, description en anglais). Sans ça, l'appel apparaît quand même dans `/admin/logs` et le bilan mensuel, mais sous sa clé brute.

### Ajouter un brief Watch List
1. Définir le `kind` et le type `BriefContent` dans [lib/watchlist/briefs.ts](lib/watchlist/briefs.ts) (mettre à jour le CHECK constraint de la migration `watchlist_company_briefs.sql`)
2. Créer la route `app/api/watchlist/companies/[id]/briefs/<kind>/route.ts` qui upsert `status=running` puis trigger la BG fn
3. Créer la BG fn dans `netlify/functions/watchlist-<kind>-background.mts`
4. Ajouter le rendu dans [app/watchlist/[id]/_components/brief-section.tsx](app/watchlist/%5Bid%5D/_components/brief-section.tsx)

### Modifier le scoring des deals
[app/api/deals/score/route.ts](app/api/deals/score/route.ts) — prompt Claude. Modèle de scoring : [lib/deal-scoring.ts](lib/deal-scoring.ts).

### Modifier le briefing
- Collecte : [app/api/briefing/gather/route.ts](app/api/briefing/gather/route.ts)
- Synthèse : [app/api/briefing/synthesize/route.ts](app/api/briefing/synthesize/route.ts)
- Guide : [lib/guides/briefing.ts](lib/guides/briefing.ts)

### Modifier l'analyse Sales Coach
- Orchestration : [lib/sales-coach/run-analysis.ts](lib/sales-coach/run-analysis.ts)
- Guide / prompt : [lib/guides/sales-coach.ts](lib/guides/sales-coach.ts)
- Post Slack : [lib/sales-coach/slack.ts](lib/sales-coach/slack.ts)

### Ajouter une source marketing
- GA4 : [lib/google-analytics.ts](lib/google-analytics.ts) + [lib/ga4-catalog.ts](lib/ga4-catalog.ts)
- Search Console : [lib/google-search-console.ts](lib/google-search-console.ts)
- WordPress : [lib/wordpress.ts](lib/wordpress.ts)
- Brancher dans : [app/api/marketing/overview/route.ts](app/api/marketing/overview/route.ts)

### Ajouter une nouvelle page
1. Créer `app/<page>/page.tsx`
2. Ajouter le lien dans [components/sidebar.tsx](components/sidebar.tsx)
3. Créer les routes API dans `app/api/<page>/`
4. Si SWR : ajouter un hook dans [lib/hooks/](lib/hooks/)

### Modifier un cron
Éditer le fichier dans [netlify/functions/](netlify/functions/) puis ajuster le `schedule` cron dans la `config` exportée.

---

> **Note navigation** : La page `/watchlist` existe et est fonctionnelle (comptes + onglet Lists) mais son entrée est commentée dans [components/sidebar.tsx](components/sidebar.tsx) ; on y accède via le lien « Créer une liste » de Mass Prospection (`/lists` y redirige). Les pages `/intel`, `/enrichment` et `/linkedin-test` ont été supprimées (refonte intel/linkedin/radar), de même que la table `market_signals`.

*Coachello · CoachelloHQ · Interne · Confidentiel · Juin 2026*

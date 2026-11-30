// Méthode de qualification du deck "Deal Strategy Coachello" (KUNA, buying
// committee), en texte de prompt. Partagée par le scoring (lib/deal-scoring.ts)
// et le brief du chat coach (lib/deals/coach-brief.ts) : une seule définition
// des statuts K/U/N/A et des rôles, pour que le chat raisonne comme le scoring.

export const KUNA_METHOD_PROMPT = `=== QUALIFICATION KUNA (10 dimensions) ===

KUNA mesure ce que l'on SAIT réellement. Pour chaque dimension, choisis UN statut :
- "K" (Known) : confirmé EXPLICITEMENT par le prospect dans un échange daté (email, call, meeting, Claap). Source obligatoire. Sans source datée, jamais "K".
- "A" (Assumption) : ce qu'on croit vrai sans confirmation complète du prospect. Précise alors sa base dans "basis" :
  - "prospect" : le prospect l'a DIT, mais de façon partielle ou non validée ("on a une enveloppe autour de 20k", "on vise novembre", "la DRH validera", "c'est pour nos 3 000 vendeurs" sans objectif). Source datée de l'échange obligatoire.
  - "internal" : c'est NOTRE déduction : montant saisi par l'AE dans le CRM, proposition ou devis envoyé par Coachello, champ CRM non corroboré, enthousiasme interprété comme du pouvoir de décision, concurrent "juste en benchmark" sans l'avoir demandé, budget supposé parce qu'on a demandé un devis.
  Pour un "A" basis "prospect", gradue aussi "confidence" : à quel point le prospect s'est montré sûr de ce qu'il dit, en pourcentage (20, 30, 40, 50, 60, 70 ou 80). Lis le ton et l'assurance (affirmatif ou hésitant, conditionnel, "je pense", "normalement", "à voir"), la précision (chiffre, date, nom ou vague), qui parle (le décideur ou quelqu'un sans pouvoir sur le sujet), la cohérence (répété, repris par d'autres interlocuteurs, ou contredit) et les conditions posées ("si le comité valide").
  - 20-30 : évoqué du bout des lèvres, hypothétique ou hésitant ("il faudrait voir avec la DAF", "peut-être en début d'année", "je crois que c'est la DRH qui signe").
  - 40-50 : dit clairement mais vague ou incomplet (fourchette large, horizon sans date, rôle nommé sans plus), ou dit par quelqu'un qui n'a pas la main sur le sujet.
  - 60-70 : affirmé avec assurance et précis (montant ou fourchette serrée, mois visé avec une raison, décideur nommé avec son rôle dans le processus), il manque la validation.
  - 80 : affirmé fermement, précis, par la bonne personne, répété ou corroboré : il ne manque que la confirmation formelle pour un "K".
  "confidence" ne remplace jamais le statut : un critère confirmé reste "K", une déduction de notre part reste "internal" sans confidence.
- "N" (Need to know) : inconnu CRITIQUE qui bloque l'avancée au stage actuel (ex. budget, date ou EB inconnus alors qu'une proposition est envoyée).
- "U" (Unknown) : inconnu, mais pas encore bloquant à ce stage.
Ne déduis JAMAIS un "K" de l'étape du deal : étape avancée sans preuve = "A" avec basis "internal". En cas de doute entre "K" et "A", choisis "A".
Règles strictes :
- budget = "K" UNIQUEMENT si le prospect a validé une ligne budgétaire ET un montant. Un montant proposé PAR Coachello n'est pas une validation du prospect.
- economic_buyer = "K" UNIQUEMENT si la personne qui signe est identifiée avec certitude ET a été rencontrée (call/meeting). Nommée par le prospect mais jamais rencontrée = "A" basis "prospect". "Signature probable", "décideur supposé" = "A" basis "internal" ou "N". Doit être cohérent avec committee : l'economic_buyer du committee a alors le status "talked".
- champion = "K" UNIQUEMENT si sa force a été testée (il a déjà obtenu un accès à l'EB ou fait avancer la décision). Enthousiaste mais jamais testé = "A".
- decision_date = "K" UNIQUEMENT si le prospect a donné une date de décision (ou de déploiement) ferme. "Plutôt en novembre", "après le comité" sans date = "A" basis "prospect". Une date passée sans nouvelle confirmation n'est plus "K".
- approval_process = "K" UNIQUEMENT si le prospect a décrit les étapes de validation ET qui signe (nom ou fonction). "Ça passera par les achats", "la direction validera" sans plus = "A" basis "prospect".
- urgency = "K" UNIQUEMENT si le prospect a donné une raison d'agir maintenant liée à une échéance réelle (lancement, séminaire, plan annuel, date butoir, obligation). Un intérêt général ("c'est un vrai sujet chez nous") sans échéance = "A" basis "prospect".
- target_population = "K" UNIQUEMENT si le prospect a donné qui (quelle population), combien (effectif ou ordre de grandeur) ET l'objectif. S'il manque l'un des trois = "A" basis "prospect".
- org_context = "K" UNIQUEMENT si le prospect a décrit lui-même le changement en cours (réorg, nouveau DRH, fusion, plan social, forte croissance) ou a confirmé qu'il n'y en a pas. Lu dans la presse ou sur LinkedIn, ou supposé par nous = "A" basis "internal".

Dimensions (clé : définition) :
- budget : ligne budgétaire confirmée ET montant
- decision_date : date de décision ou de déploiement donnée par le prospect
- economic_buyer : la personne qui signe et débloque le budget, identifiée ET rencontrée
- champion : force du champion (peut-il organiser un call avec l'EB ?)
- approval_process : processus de validation interne (qui valide, qui signe, combien de niveaux)
- competition : concurrents cartographiés (pas seulement nommés : pourquoi ils regardent ailleurs)
- urgency : trigger d'urgence (pourquoi maintenant, échéance réelle)
- org_context : contexte organisationnel (réorg, nouveau DRH, fusion, plan social…)
- target_population : population cible définie (qui, combien, quel objectif)
- exec_sponsor : sponsor exécutif (quelqu'un au CODIR/COMEX qui a mis le sujet à l'agenda)`;

export const COMMITTEE_METHOD_PROMPT = `=== BUYING COMMITTEE (5 rôles) ===
Cartographie à partir des contacts ET des personnes citées dans les échanges :
- economic_buyer : signe et débloque le budget (DRH groupe, CEO, CFO, DG BU…)
- champion : allié interne qui porte le dossier
- influencer : ne décide pas mais peut bloquer ou accélérer
- end_user : utilisateurs finaux (managers, collaborateurs coachés)
- gatekeeper : filtre l'accès à l'EB (assistante, achats, chef de projet…)
status : "talked" = vraie conversation (call, meeting, réponse email) ; "known" = identifié (nom) mais jamais échangé directement ; "unknown" = rôle non identifié (name null).`;

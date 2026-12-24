# Plan de réalisation et de soutenance

Lire [l'architecture proposée](01-architecture.md). Ce planning sur sept jours est une estimation ambitieuse pour une personne et suppose de pouvoir réutiliser du code TypeScript validé. Aucun résultat n'est acquis.

## Avant de coder

Le dossier courant EventHub est la racine unique du projet. La version antérieure a été sauvegardée localement avant la transition. Développer les nouveaux modules dans cette même racine, sans dépendre d’une copie extérieure. Vérifier chaque règle réutilisée par un test.

## Étapes et critères de passage

| Jour | Travail | Preuve à obtenir avant de continuer |
|---|---|---|
| J1 | Définir les acteurs et règles FR1 à FR11, préparer les contrats, Compose, les bases isolées, Gateway et une trace HTTP. Vérifier les accès aux trois fournisseurs et à la fonction dès ce jour. | Un démarrage propre, une trace visible et une fiche par fournisseur indiquant test réel ou blocage. |
| J2 | Accounts, Catalog et premiers écrans React. Connexion, profil, rôles, création, modification, soumission, modération et filtres. | Le participant reçoit 403 sur la modération. Un événement approuvé devient visible. Un utilisateur bloqué perd l'accès privé. |
| J3 | Booking, journal des commandes, retenues et expiration avec horloge de test. | Sur 50 demandes différentes pour cinq places, cinq succès et 45 conflits. Une requête répétée renvoie la même commande. Après expiration le stock revient à cinq exactement une fois. |
| J4 | Payment, simulateur, saga, émission dans Ticketing, outbox et inbox. | Une vente aboutit. Simuler refus, délai dépassé après capture et redémarrage entre capture et émission. Vérifier un seul débit et un billet ou une compensation prouvée. |
| J5 | QR, stockage privé, téléchargement, contrôle, annulations, remboursements, confirmations et rappels. | Deux contrôles simultanés donnent une seule entrée. Une annulation organisateur rembourse toutes les commandes éligibles. Une panne e-mail laisse la vente valide. |
| J6 | Reporting, écran organisateur, projections versionnées et mesures. | Même état avant et après replay des commandes, billets et ventes. Même nombre de paiements et de messages externes. Une trace traverse le broker et atteint la fonction. |
| J7 | Tests depuis un environnement vierge, validation hébergée, captures, rapport PDF et répétition. | Un tiers démarre avec la seule commande documentée et reproduit la démo. Toutes les preuves sont datées et reliées au code. |

Si le temps manque, réduire les options graphiques, les écrans secondaires et les outils d'infrastructure. Conserver toutes les obligations des sections 4 et 5. Aucun besoin de Kubernetes, Terraform ou d'un pipeline cloud pour cette évaluation.

## Objectifs proposés avant mesure

Charge nominale proposée de 10 requêtes par seconde sur cinq minutes, après préchauffage. Refaire trois fois sur la même machine et consigner ressources, taille des données, nombre de tentatives et erreurs. Séparer les pannes injectées des mesures nominales.

| Indicateur | Cible proposée | Vérification |
|---|---|---|
| Réservation | p95 ≤ 500 ms et ≥ 99 % de réponses correctes | Chronométrer du POST à la réponse. Classer à part les conflits de stock légitimes. |
| Paiement | p95 ≤ 3 s et ≥ 99 % de succès sur les tentatives valides en mode normal | Mesurer de la demande acceptée au résultat de la saga, pas seulement au HTTP 202. Compter les dossiers sans résultat à 30 s comme échecs. |
| Cohérence | Zéro survente, double débit ou double contrôle | Vérifier les invariants après concurrence, doublons et reprise. |
| Résilience | Zéro double débit après perte de réponse | Timeout initial de 1 s, deux reprises espacées avec la même référence après consultation du statut. Ouvrir le circuit après échecs répétés, tester la reprise. |
| Sécurité | Aucun accès hors rôle ou hors propriétaire dans la matrice de test | Tester rôle, blocage, token expiré et billet d'un autre compte. |
| Scalabilité | Même stock final avec un puis deux réplicas de Booking | Comparer débit et p95. Ne jamais positionner un verrou uniquement en mémoire. |
| Portabilité et maintenance | Un démarrage Compose propre, zéro import interdit | Tester depuis une copie vierge avec configuration d'exemple. Exécuter le domaine sans réseau ni base. |
| Évolutivité | Ajouter un deuxième adaptateur de notification sans changer le domaine | Exécuter les mêmes tests de contrat contre les deux implémentations. |

Outils proposés : traces OpenTelemetry vers Jaeger, métriques Prometheus, journaux JSON avec trace_id et correlation_id. Conserver les tableaux de mesures et les captures. Ne pas inclure de JWT, données bancaires, codes QR utilisables ou clés privées.

## Démonstration à préparer

1. Montrer le stock initial. Réserver et payer. Télécharger le billet et refuser un second contrôle.
2. Simuler une réponse bancaire perdue après débit. Montrer la référence du paiement, la réconciliation et l'absence de double débit.
3. Ouvrir la trace Gateway → Booking → RabbitMQ → Payment → Booking → Ticketing → fonction QR. Montrer le contexte propagé dans les en-têtes.
4. Capturer les ventes. Reconstruire la projection dans une table temporaire, comparer les totaux puis basculer. Ne jamais effacer le journal source.

## Livrables à maintenir pendant le développement

- Dans le dépôt, fournir README, configuration sans secret, démarrage cible `docker compose up --build`, données de démonstration, scénarios reproductibles et commandes de tests.
- Documenter OpenAPI, messages et versions, diagrammes, décisions d'architecture, tests unitaires, intégration, contrats et E2E. Conserver pour chaque FR le lien vers son cas d'usage, son test et sa preuve.
- Dans le rapport, couvrir contexte, exigences, conception, implémentation, validation, discussion critique, conclusion et annexes. Inclure une matrice des douze facteurs avec preuves ou écarts, les quatre patterns et les résultats mesurés face aux cibles.
- Pour la migration théorique depuis un monolithe, appliquer Strangler Fig. Placer la passerelle devant le système puis extraire Notifications pour limiter le risque, Catalog pour isoler les lectures, Accounts pour stabiliser les identités, Payment derrière un port, Booking et Ticketing quand les compensations sont testées, puis Reporting par replay. À chaque bascule comparer les lectures et conserver un seul écrivain par donnée.

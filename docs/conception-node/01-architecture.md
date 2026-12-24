# EventHub Node.js — architecture proposée

Document de conception, sans changement du code existant. Référence principale « Final Project Description.pdf », pages 1 à 6. Le PDF laisse la stack libre. Les choix ci-dessous tiennent compte du travail individuel, de la préférence pour TypeScript, du lancement Compose et de la précision donnée sur les services réellement hébergés.

## Quelle décomposition choisir ?

| Option | Atout | Coût pour la soutenance |
|---|---|---|
| Monolithe modulaire avec tâches asynchrones | Débogage simple, transactions locales | Utile comme point de départ théorique de la migration. À lui seul il ne satisfait pas les microservices obligatoires. |
| Sept services métier, une passerelle et une fonction | La réservation reste atomique et la saga couvre le paiement et le billet. Chaque frontière se justifie par une règle métier ou une charge différente. | Demande des contrats, un broker et des tests de panne. Choix recommandé. |
| Inventaire, tarification, recherche et contrôle séparés en plus | Réplication et évolution indépendantes si les volumes le justifient | Une réservation doit alors survivre à la perte de réponse du service de stock. Davantage de compensations et de scénarios à tester seul. |

## Architecture cible

Les flèches HTTP portent les requêtes synchrones. Les échanges via RabbitMQ sont asynchrones. Le simulateur est un processus externe de test. La passerelle ne possède aucune règle de vente.

```mermaid
flowchart LR
  UI[React] -->|Connexion| Auth[Supabase Auth]
  UI -->|HTTP avec JWT| G[Gateway NestJS]
  G --> U[Accounts]
  G --> C[Catalog]
  G --> B[Booking]
  G --> T[Ticketing]
  G --> R[Reporting]
  C -->|Publication et annulation| Q[RabbitMQ]
  B <-->|Saga| Q
  P[Payment] <--> Q
  P -->|HTTP| S[Simulateur bancaire]
  T <--> Q
  Q --> R
  Q --> N[Notifications]
  N --> E[Resend]
  Q -->|TicketIssued| F[Fonction QR]
  F --> O[Stockage objet privé]
  F -->|QrReady| Q
  T -->|Lecture autorisée| O
```

| Service | Données dont il est propriétaire | Exigences et limites |
|---|---|---|
| Accounts | Identifiant externe, profil, rôles, blocage | FR1, FR10. Le fournisseur authentifie. Accounts contrôle les droits. Les comptes publics ne peuvent pas choisir le rôle administrateur. |
| Catalog | Événement, lieu, date, tarifs et capacité configurée, état de modération | FR2, FR3, FR10. Recherche SQL indexée. Une publication approuvée transmet une version immuable des tarifs à Booking. |
| Booking | Quotas vendables, retenues, commandes et saga | FR4, FR7. L'unique écrivain du stock. Le prix appliqué est enregistré sur la commande. |
| Payment | Tentatives, référence externe, remboursements | FR5, FR7. Aucun numéro de carte. Le simulateur expose succès, refus, indisponibilité, réponse tardive et consultation du résultat. |
| Ticketing | Historique des billets, révocation, contrôle, référence privée du QR | FR6, FR11. L'organisateur doit posséder l'événement. |
| Reporting | Projection des ventes par événement et position de lecture | FR9. Aucune jointure avec les bases des autres services. |
| Notifications | Envois, rappels programmés et déduplication | FR8. Un incident de messagerie ne bloque pas un paiement. |

Une instance PostgreSQL locale suffit avec une base et un compte SQL par service. La passerelle consulte Accounts pour les actions protégées. Refus si le rôle ou le blocage ne peuvent pas être vérifiés. Le catalogue public reste accessible. Les secrets et données personnelles sont exclus des traces et des messages de vente.

## Réservation de la dernière place

```mermaid
sequenceDiagram
  participant A as Participant
  participant B as Booking via Gateway
  participant P as Payment
  participant T as Ticketing
  participant F as Fonction QR
  A->>B: POST /orders avec Idempotency-Key
  B->>B: Stock, OrderHeld et outbox dans une transaction
  B-->>A: 201 avec date limite ou 409 si complet
  A->>B: POST /orders/{id}/payment
  B-->>A: 202 avec référence de suivi
  B-->>P: ChargeRequested
  alt Paiement confirmé pendant la retenue
    P-->>B: PaymentCaptured
    B-->>T: IssueTickets
    T-->>B: TicketsIssued
    T-->>F: TicketIssued par billet
    F-->>T: QrReady
    B-->>A: GET /orders/{id} retourne COMPLETED
  else Refus ou expiration
    P-->>B: PaymentDeclined ou résultat inconnu
    B->>B: Réconcilier puis libérer ou rembourser
  end
```

- À la publication, Booking initialise une seule fois les quotas. Une republication ne réinitialise jamais le stock vendu. La réservation attend l'ouverture effective. Les modifications de capacité après ouverture sont exclues de la première version.
- Transaction locale avec décrément conditionnel si disponible ≥ quantité et vente ouverte. Verrouiller les catégories dans un ordre stable. Si une catégorie échoue, tout annuler. Contrainte unique sur participant et clé de requête. Une même clé avec un corps différent renvoie 409.
- La saga persistée par Booking reprend après redémarrage. La retenue dure dix minutes par choix de conception. Une transition conditionnelle arbitre expiration et paiement. Un paiement inconnu est réconcilié avec le simulateur avant toute nouvelle tentative. Une capture tardive déclenche un remboursement dédupliqué.
- Après capture, rejouer la commande d'émission avec une clé unique par place. En cas d'échec durable, interdire toute émission tardive, révoquer les billets éventuels, rembourser et restituer les places une seule fois. Suivre les dossiers en compensation jusqu'à résolution. Une panne du rendu QR laisse le billet consultable par son code.
- Annulation par le participant selon la politique publiée. Ticketing arbitre révocation et contrôle dans la même transaction. Annulation par l'organisateur avec fermeture des ventes, traitement de toutes les commandes et remboursement intégral. Signaler les remboursements en attente.
- Chaque producteur écrit son outbox dans sa transaction. Chaque consommateur persistant écrit son inbox et ses effets locaux ensemble. Les reprises utilisent des délais croissants et une file d'échec. Le prestataire de paiement doit reconnaître la même référence après une perte de réponse.

## Historique et lecture

Orders et Tickets sont reconstruits par flux depuis les événements immuables. Contrainte unique sur (stream_id, version). Séparer version du flux et version du schéma. Tester la conversion d'un ancien TicketIssued v1 vers v2. Conserver message_id, type, occurred_at, correlation_id, causation_id et traceparent. Le replay n'envoie ni courriel ni ordre de paiement.

Reporting conserve un journal durable des faits utiles reçus par inbox. La reconstruction relit ce journal, y compris les capacités initiales, dans une projection temporaire, rattrape les nouveaux messages puis remplace la projection. Vérifier séparément la reconstruction des agrégats Orders et Tickets. RabbitMQ assure la livraison. Une file déjà acquittée ne suffit pas pour le replay.

Le tableau présente les ventes, les retenues actives, les places disponibles et le revenu net par événement. Disponible = capacité − ventes valides − retenues actives. Revenu net = captures − remboursements confirmés. Afficher la date de mise à jour. Booking reste seul habilité à confirmer la disponibilité.

## Trois services hébergés et une fonction

| Besoin | Candidat hébergé | Démo locale et preuve attendue |
|---|---|---|
| Authentification | Supabase Auth | Identité de test locale isolée. Prouver une connexion réelle et le rejet d'un jeton invalide. |
| Stockage privé | Cloudflare R2 | Adaptateur local de fichiers. Prouver un dépôt puis un téléchargement réservé au propriétaire. |
| E-mail transactionnel | Resend | Mailpit. Prouver l'envoi à une adresse de test autorisée et enregistrer la référence sans données personnelles. |

Ces intégrations restent proposées. Confirmer que le professeur accepte le prestataire d'e-mail comme BaaS. Alternative pour le troisième service, PostgreSQL managé dédié à Reporting. Les adaptateurs locaux permettent la répétition hors connexion, sans constituer une preuve d'hébergement.

Fonction TypeScript courte et sans état, invoquée par un déclencheur sur TicketIssued. En local, un adaptateur consomme le message et appelle le handler. En mode hébergé, un relais appelle la fonction avec authentification, traceparent et identifiant du billet. Même clé objet privée à chaque reprise. Le relais publie QrReady après réussite. Un appel répété ne crée aucun billet supplémentaire. Conserver une trace de l'invocation réelle.

## Organisation proposée du dépôt

```text
apps/
  web/  gateway/  payment-simulator/
services/
  accounts/  catalog/  booking/  payment/  ticketing/  reporting/  notifications/
functions/qr/
packages/
  contracts/  telemetry/  test-support/
tests/
  contracts/  e2e/  concurrency/  replay/
docs/
  adr/  diagrams/  evidence/  report/
compose.yaml  .env.example  README.md
```

Chaque service possède domain/, application/, ports/, adapters/ et un fichier de composition. Le domaine TypeScript pur ignore NestJS, SQL et RabbitMQ. Les cas d'usage dépendent de ports. Les adaptateurs implémentent les ports. Interdire par test les imports entre domaines et les dépendances techniques du domaine. Partager les contrats de messages, jamais les entités métier.

Quatre patterns justifiés par des changements réels : Strategy pour les politiques de remboursement, State pour les transitions de commande, Adapter pour changer de prestataire et Repository pour charger ou enregistrer les flux. Les documenter avec un test chacun.

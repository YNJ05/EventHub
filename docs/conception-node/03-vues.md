# Acteurs et vues C4

## Cas d’utilisation

Les identifiants FR correspondent à la section 4.2 du cahier des charges. L’organisateur assure le contrôle à l’entrée. Un quatrième rôle n’est donc pas nécessaire.

```mermaid
flowchart LR
  V[Visiteur] --> U1([FR1 Créer un compte et se connecter])
  V --> U3([FR3 Rechercher])
  P[Participant] --> U3
  P --> U4([FR4 Réserver])
  P --> U5([FR5 Payer])
  P --> U6([FR6 Télécharger son billet])
  P --> U7([FR7 Annuler sa commande])
  O[Organisateur] --> U2([FR2 Gérer la programmation])
  O --> U9([FR9 Suivre les ventes])
  O --> U11([FR11 Contrôler une entrée])
  A[Administrateur] --> U10([FR10 Modérer et bloquer])
  U5 --> B[Prestataire simulé]
  U7 --> B
  U2 -->|Annulation collective| U8([FR8 Envoyer les messages])
  U5 -->|Confirmation| U8
  U7 --> U8
  U8 --> M[Fournisseur e-mail]
```

## C4 niveau 1 · Contexte

```mermaid
flowchart LR
  P[Participant] -->|Réserver et payer| H[EventHub]
  O[Organisateur] -->|Publier et contrôler| H
  A[Administrateur] -->|Modérer| H
  H -->|Identité| I[Supabase Auth]
  H -->|Capture et remboursement| S[Simulateur bancaire]
  H -->|Billets privés| R[Stockage objet]
  H -->|Confirmations et rappels| E[Prestataire e-mail]
```

## C4 niveau 2 · Conteneurs applicatifs

La [vue des services](01-architecture.md#architecture-cible) décrit les appels et les événements. Cette vue complémentaire situe les données et la supervision. Les sept bases sont isolées par droits SQL.

```mermaid
flowchart TB
  Browser[React dans le navigateur] -->|HTTP JSON| G[Gateway NestJS]
  G --> A[Accounts]
  G --> C[Catalog]
  G --> B[Booking]
  G --> T[Ticketing]
  G --> R[Reporting]
  C --> Q[RabbitMQ]
  B <--> Q
  Q <--> P[Payment]
  Q <--> T
  Q --> N[Notifications]
  Q --> R
  Q <--> F[Relais et fonction QR]
  A --> DA[(Profils)]
  C --> DC[(Catalogue)]
  B --> DB[(Commandes et quotas)]
  T --> DT[(Billets)]
  R --> DR[(Ventes)]
  P --> DP[(Paiements)]
  N --> DN[(Envois)]
  G -.-> X[OpenTelemetry]
  B -.-> X
  P -.-> X
  T -.-> X
  F -.-> X
  X --> J[Jaeger]
```

## C4 niveau 3 · Composants de Booking

Les flèches représentent les dépendances du code. Le module de démarrage injecte les implémentations des ports. Le domaine reste testable avec des objets en mémoire.

```mermaid
flowchart LR
  Http[Contrôleur NestJS] --> Hold[Créer une retenue]
  Worker[Consommateur AMQP] --> Saga[Orchestrer la commande]
  Timer[Planificateur] --> Expire[Expirer les retenues]
  Hold --> Order[Order et règles de prix]
  Expire --> Order
  Saga --> Order
  Hold --> U[Port UnitOfWork]
  Expire --> U
  Saga --> U
  SQL[Adaptateur PostgreSQL] --> U
  Relay[Relais outbox] --> Pub[Port de publication]
  AMQP[Adaptateur RabbitMQ] --> Pub
```

## Traçabilité et critères d’acceptation

| ID | Interface cible de la passerelle sous /api/v1 | Contrôle à automatiser |
|---|---|---|
| FR1 | GET et PATCH /me après connexion auprès du fournisseur | Modifier son nom sans pouvoir s’attribuer le rôle admin. |
| FR2 | POST /events, PATCH /events/{id}, POST /events/{id}/publish et /cancel | Seul le propriétaire soumet son brouillon. Les tarifs restent fixes après ouverture. |
| FR3 | GET /events avec q, city, category, from, to, cursor | Les filtres se cumulent et excluent les événements suspendus. |
| FR4 | POST /orders | 5 succès pour 50 demandes sur 5 places, aucune quantité négative. |
| FR5 | POST /orders/{id}/payment puis GET /orders/{id} | Après une réponse perdue, la même référence ne produit qu’une capture. |
| FR6 | GET /tickets puis GET /tickets/{id}/qr | Le propriétaire télécharge le fichier. Un autre participant reçoit 403. |
| FR7 | POST /orders/{id}/cancel ou /events/{id}/cancel | Rejouer la demande ne double ni le remboursement ni la restitution du stock. |
| FR8 | Consommateur et horloge interne | Un rappel programmé est supprimé après annulation. |
| FR9 | GET /reports/events | Le propriétaire voit ses événements. Les totaux restent identiques après replay. |
| FR10 | POST /admin/events/{id}/approve ou /suspend, DELETE /admin/events/{id}, POST /admin/users/{id}/block | Le compte bloqué perd ses accès privés même avec un jeton valide. |
| FR11 | POST /checkins | Deux scans simultanés donnent un succès et un conflit. |

Les routes de ce tableau constituent le périmètre cible. Les schémas HTTP détaillés de la première tranche se trouvent dans [openapi.yaml](openapi.yaml).

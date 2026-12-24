# Contrats de la première tranche

Le [contrat HTTP](openapi.yaml) décrit les opérations de la passerelle. La connexion relève du fournisseur d’identité. Un statut 202 indique une demande acceptée. Pour afficher une confirmation, attendre COMPLETED. Le prix, le propriétaire et les droits proviennent du serveur.

## Catalogue des échanges RabbitMQ

[Schéma JSON v1](messages.schema.json) · [Exemple de débit confirmé](payment-captured.json)

| Type | Émetteur | Destinataire | Champs obligatoires du payload |
|---|---|---|---|
| EventPublished | Catalog | Booking | event_id, organizer_id, revision, starts_at, tariffs |
| EventSuspended | Catalog | Booking | event_id, revision |
| EventCancelled | Catalog | Booking | event_id, revision |
| ChargeRequested | Booking | Payment | order_id, attempt_id, amount_cents, currency, payment_ref |
| PaymentCaptured | Payment | Booking | order_id, attempt_id, amount_cents, currency, captured_at |
| PaymentDeclined | Payment | Booking | order_id, attempt_id, reason |
| PaymentUnknown | Payment | Booking | order_id, attempt_id |
| IssueTickets | Booking | Ticketing | order_id, event_id, owner_id, organizer_id, quantity |
| TicketIssued | Ticketing | Relais QR | order_id, ticket_id, event_id |
| TicketsIssued | Ticketing | Booking | order_id, ticket_ids |
| QrReady | Relais QR | Ticketing | ticket_id, object_key |
| RevokeTickets | Booking | Ticketing | order_id, reason |
| TicketsRevoked | Ticketing | Booking | order_id |
| RevocationRejected | Ticketing | Booking | order_id, reason |
| RefundRequested | Booking | Payment | order_id, attempt_id, refund_id, amount_cents, currency |
| PaymentRefunded | Payment | Booking | order_id, refund_id, amount_cents, currency |
| OrderCompleted | Booking | Notifications | order_id, owner_id, event_id, starts_at |
| OrderCancelled | Booking | Notifications | order_id, owner_id, event_id |
| SalesSnapshotChanged | Booking | Reporting | event_id, organizer_id, revision, capacity, held, sold, captured_cents, refunded_cents |

## Règles de livraison

- Les commandes ChargeRequested, IssueTickets, RevokeTickets et RefundRequested ciblent un seul service logique. Les autres messages décrivent des faits. Un consommateur possède sa propre file durable. Le retrait administratif produit EventCancelled.
- message_id identifie la publication. correlation_id suit une saga. causation_id référence la requête initiale ou le message déclencheur. event_id identifie le spectacle. Dans les journaux internes, l’identifiant unique d’une écriture est distinct et n’est jamais l’identifiant du spectacle.
- Le producteur propage traceparent. Le consommateur restaure le contexte, écrit son inbox et ses effets locaux dans la même transaction puis acquitte. Une reprise conserve message_id. En cas de panne persistante, placer le message en file d’échec et alerter.
- payment_ref est une référence opaque du simulateur. Aucun secret bancaire, mot de passe, JWT, code d’entrée ou e-mail en clair dans les messages. Notifications résout le destinataire via Accounts. Le relais QR obtient le code auprès de Ticketing par un canal interne authentifié et transmet le minimum à la fonction.
- Le premier contrat est strict. Pour modifier un payload, introduire une v2 et son convertisseur, déployer les lecteurs compatibles avant les producteurs puis rejouer les exemples v1. Une version inconnue est isolée. Les événements internes des agrégats et les messages d’intégration ont des cycles de version distincts.
- Contrôles applicatifs additionnels : tarifs distincts, devise et montant cohérents avec la tentative, sold + held ≤ capacity, refunded_cents ≤ captured_cents et même propriétaire sur toutes les lignes. Le schéma seul ne vérifie pas ces invariants.

## Vérifier les fichiers

Depuis la racine, exécuter `node docs/conception-node/verify.cjs` avec Node.js, yaml 2, ajv 8 et ajv-formats 2 ou 3 disponibles. Ce contrôle porte sur les contrats statiques. Les tests contre les services exécutés et le rendu des diagrammes restent à réaliser.

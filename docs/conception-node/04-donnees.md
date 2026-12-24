# Données, cohérence et scénarios de panne

## Modèle logique

Les relations dessinées sont locales à chaque base. Les UUID échangés entre services sont des références opaques sans clé étrangère interbase. Les prix sont en centimes MAD et les dates en UTC. Le serveur calcule le prix depuis la version de tarif publiée.

```mermaid
erDiagram
  CATALOG_EVENT ||--|{ TARIFF : propose
  CATALOG_EVENT {
    uuid id PK
    uuid organizer_id
    string status
    int revision
    timestamp starts_at
  }
  TARIFF {
    uuid id PK
    uuid event_id FK
    int capacity
    int price_cents
  }
  QUOTA ||--o{ HOLD_LINE : reserve
  ORDER_VIEW ||--|{ HOLD_LINE : contient
  ORDER_VIEW ||--|| SAGA : pilote
  QUOTA {
    uuid ticket_type_id PK
    uuid event_id
    int capacity
    int available
    int revision
    boolean open
  }
  ORDER_VIEW {
    uuid id PK
    uuid buyer_id
    uuid event_id
    string state
    timestamp expires_at
    int total_cents
    int version
  }
  HOLD_LINE {
    uuid order_id PK,FK
    uuid ticket_type_id PK,FK
    int quantity
    int unit_price_cents
  }
  SAGA {
    uuid order_id PK,FK
    string step
    uuid attempt_id
    timestamp next_retry_at
  }
  CAPTURE ||--o{ REFUND : rembourse
  CAPTURE {
    uuid attempt_id PK
    uuid order_id
    string provider_reference UK
    int amount_cents
    string status
  }
  REFUND {
    uuid refund_id PK
    uuid attempt_id FK
    int amount_cents
    string status
  }
  TICKET_VIEW ||--o| ADMISSION : autorise
  TICKET_VIEW {
    uuid id PK
    uuid order_id
    int seat_index
    uuid owner_id
    string status
    int version
    string object_key
  }
  ADMISSION {
    uuid ticket_id PK,FK
    timestamp used_at
    uuid organizer_id
  }
```

| Base | Tables complémentaires et clés |
|---|---|
| Accounts | profile avec id et subject externe unique, display_name, role, blocked et version. |
| Catalog | Index sur statut, date, catégorie et ville. Recherche textuelle sur titre et description. |
| Booking | order_events, idempotency avec unicité sur acteur, opération et clé, empreinte de requête et réponse. Index partiel des retenues arrivant à échéance. |
| Payment | Une seule capture réussie par commande. Somme remboursée plafonnée au montant capturé sous verrou. |
| Ticketing | ticket_events, unicité du couple order_id et seat_index, registre des commandes révoquées pour interdire une émission tardive. |
| Notifications | delivery unique par notification_id et canal, due_at, status et attempts. |
| Reporting | facts avec message_id unique et position locale, sales_by_event par événement, checkpoint par projection. |

Chaque journal contient stream_id, stream_version, type, schema_version, payload, occurred_at et journal_entry_id unique. L’unicité du couple flux et version rejette deux écritures concurrentes. Les vues se reconstruisent depuis les journaux. Les services producteurs ont une outbox et les consommateurs persistants une inbox.

## Vente et expiration

Un événement suit DRAFT → PENDING_REVIEW → PUBLISHED. La suspension ferme les ventes. Une réactivation utilise la révision suivante sans réinitialiser les quotas. Le retrait et l’annulation sont terminaux. Tant que Booking n’a pas confirmé la fermeture, afficher « fermeture en cours ». Traiter aussi les commandes acceptées entre la demande de fermeture et son application.

```mermaid
stateDiagram-v2
  [*] --> HELD
  HELD --> EXPIRED : échéance
  HELD --> CANCELLED : abandon
  HELD --> PAYING : tentative
  PAYING --> HELD : refus avant échéance
  PAYING --> EXPIRED : refus après échéance
  PAYING --> RECONCILING : réponse inconnue
  RECONCILING --> EXPIRED : absence de débit confirmée après échéance
  RECONCILING --> HELD : refus avant échéance
  RECONCILING --> PAID : capture dans les délais
  PAYING --> PAID : capture dans les délais
  PAYING --> REFUNDING : capture tardive
  RECONCILING --> REFUNDING : capture tardive
  PAID --> COMPLETED : billets émis
  PAID --> REVOKING : émission en échec durable
  COMPLETED --> REVOKING : demande d’annulation
  REVOKING --> COMPLETED : billet déjà utilisé et annulation individuelle
  REVOKING --> REFUNDING : révocation confirmée
  REVOKING --> CANCELLED : révocation sans remboursement
  REFUNDING --> CANCELLED : remboursement confirmé
```

La transaction de réservation vérifie la clé d’idempotence et verrouille les tarifs par UUID croissant. Une seule ligne doit être modifiée par tarif. À la première absence de ligne, annuler toute la transaction et retourner 409. Persister ensuite les lignes, le journal, la vue, la saga et l’outbox avant COMMIT.

```sql
UPDATE quota
SET available = available - $2
WHERE ticket_type_id = $1 AND event_id = $3
  AND open AND $2 > 0 AND available >= $2
RETURNING available;
```

Le planificateur ne libère automatiquement que les lignes HELD échues. Si le débit est inconnu, garder le quota en quarantaine et réconcilier. Après l’échéance, une capture découverte tardivement est compensée si la vente ne peut plus être honorée. L’annulation collective positionne un indicateur durable sur chaque saga active. Avant toute transition vers PAID ou COMPLETED, contrôler cet indicateur et basculer vers compensation si nécessaire.

## Panne après débit

```mermaid
sequenceDiagram
  participant B as Booking
  participant P as Payment
  participant S as Simulateur
  participant T as Ticketing
  B-->>P: ChargeRequested avec attempt_id
  P->>S: Capturer avec la même référence
  S--xP: Capture enregistrée, réponse perdue
  P->>S: Consulter la référence après délai
  alt Capture confirmée
    S-->>P: Référence et montant
    P-->>B: PaymentCaptured
    alt Vente autorisée
      B-->>T: IssueTickets
      T-->>B: TicketsIssued
    else Vente fermée ou délai dépassé
      B-->>P: RefundRequested
      P-->>B: PaymentRefunded
    end
  else Prestataire indisponible
    P-->>B: PaymentUnknown
    Note over P,B: Reprise persistée, aucun nouveau débit indépendant
  end
```

## Contrôle concurrent et annulation

```mermaid
sequenceDiagram
  participant O as Organisateur
  participant T as Ticketing
  participant B as Booking
  participant P as Payment
  par Contrôle
    O->>T: POST /checkins
  and Annulation individuelle
    B-->>T: RevokeTickets
  end
  Note over T: Même verrou de commande pour les deux opérations
  alt Contrôle validé en premier
    T-->>O: 200 et TicketCheckedIn
    T-->>B: RevocationRejected
  else Révocation validée en premier
    T-->>O: 409 billet révoqué
    T-->>B: TicketsRevoked
    B-->>P: RefundRequested selon la politique
  end
```

Règle proposée pour conserver le comportement de la précédente démo : remboursement intégral à partir de sept jours, moitié à partir de deux jours, zéro ensuite. Calcul en heures UTC avant le début, arrondi inférieur au centime. L’annulation par l’organisateur rembourse intégralement les montants restant dus et conserve l’historique des entrées.

## Projection et replay

Booking émet SalesSnapshotChanged avec compteurs absolus et révision croissante par événement dans la transaction qui modifie ces compteurs. Reporting accepte uniquement une révision supérieure. Une réception répétée ou hors ordre ne double pas les ventes. Conserver les faits reçus avant acquittement. Reconstruire dans une table temporaire, rattraper les écritures sous verrou court, comparer les totaux et basculer atomiquement. Rejouer séparément order_events et ticket_events avec convertisseurs de versions, sans appeler de prestataire ni publier de messages.

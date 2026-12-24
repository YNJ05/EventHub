# Étape 05 · Catalog

## Démonstration

Après démarrage, [ouvrir les événements](http://localhost:8082/api/v1/events) et [consulter les places de Gnawa Night](http://localhost:8082/api/v1/events/7301382b-042a-4900-a735-b45676036169/availability). Le premier démarrage crée ce concert de démonstration une seule fois avec les identifiants du tarif de la précédente étape. Son organisateur est fictif. Pour tester l'édition, créer son propre événement.

Les appels suivants utilisent deux sessions distinctes. Suivre le [guide Accounts](06-identity.md) pour créer un administrateur et attribuer le rôle organizer au deuxième compte. Définir ORGANIZER_TOKEN et ADMIN_TOKEN dans le terminal, sans les enregistrer dans le dépôt.

```bash
API=http://localhost:8082/api/v1
curl "$API/categories"
curl "$API/events" -H "Authorization: Bearer $ORGANIZER_TOKEN" \
  -H 'Content-Type: application/json' -d '{
    "title":"Atlas Jazz","category":"concert","city":"Rabat",
    "venue":"Théâtre Mohammed V","starts_at":"2030-06-15T20:00:00Z",
    "tariffs":[{"name":"Standard","capacity":120,"price_cents":12000},
               {"name":"VIP","capacity":20,"price_cents":28000}]
  }'
read -r -p "Identifiant de l’événement : " ID
curl -X POST "$API/events/$ID/publish" -H "Authorization: Bearer $ORGANIZER_TOKEN"
curl "$API/admin/events?status=PENDING_REVIEW" -H "Authorization: Bearer $ADMIN_TOKEN"
curl -X POST "$API/admin/events/$ID/approve" -H "Authorization: Bearer $ADMIN_TOKEN"
curl "$API/events?q=jazz&city=Rabat&category=concert&from=2030-06-01&to=2030-07-01"
curl "$API/events/$ID/availability"
```

Les prix sont en centimes de dirham. Un tarif à 12000 correspond à 120 DH. Pour réserver, reprendre le champ id et un ticket_type_id de la réponse avec le [parcours participant](../../README.md#réserver).

## Droits et transitions

| Acteur | Action | Résultat |
|---|---|---|
| Public | GET /categories, /events, /events/{id}, /events/{id}/availability | Événements publiés à venir. Disponibilités calculées par Booking. |
| Organisateur | GET /organizer/events | Ses propres événements, y compris ses brouillons. |
| Organisateur | POST /events, PATCH /events/{id} | Création et édition avant validation. Fournir tariffs remplace tous les tarifs et leurs identifiants. |
| Organisateur | POST /events/{id}/publish | DRAFT vers PENDING_REVIEW. Une édition ultérieure impose une nouvelle soumission. |
| Administrateur | POST /admin/events/{id}/approve | Publication après revue ou réactivation après suspension. |
| Administrateur | POST /admin/events/{id}/suspend | Masquage immédiat dans le catalogue. Booking ferme les ventes à réception du message. |
| Organisateur | POST /events/{id}/cancel | Annulation définitive et libération des retenues en cours. |
| Administrateur | DELETE /admin/events/{id} | Retrait logique définitif avec conservation de l’historique de réservation. |

Le préfixe HTTP est /api/v1. Le [contrat OpenAPI](openapi.yaml) contient les schémas des requêtes. Les quatre catégories sont concert, conference, sports et workshop. La recherche combine texte littéral dans titre, description ou lieu, ville, catégorie et dates. from est inclus, to est exclu. Les dates sans heure sont interprétées à minuit UTC. Les pages sont ordonnées par date puis UUID. Utiliser next_cursor comme cursor avec les mêmes filtres et une limite de 1 à 100.

## Cohérence et limites

Catalog écrit le document événement et le message sortant dans la même transaction PostgreSQL. Son relais attend la confirmation de RabbitMQ avant suppression de la ligne outbox. Booking applique EventPublished, EventSuspended et EventCancelled avec un numéro de révision strictement croissant par événement. Chaque publication contient les tarifs complets. Une nouvelle livraison ou une réactivation ne réinitialise pas les places restantes. Les messages invalides ou en échec répété vont dans booking.catalog.failed.

Le catalogue et les quotas convergent de manière asynchrone. Pendant la propagation, la disponibilité peut répondre 409 STOCK_SYNC_PENDING. Une demande de réservation directe peut encore être acceptée avant application d'une fermeture. L'annulation libère les retenues actives lors du traitement, tandis qu'une suspension les laisse expirer normalement. Les remboursements nécessiteront le futur service Payment. Les catégories sont une liste fixe.

Les essais d'intégration manipulent des comptes locaux, des rôles, des événements et des commandes. Employer un projet Compose séparé. Les données de test y persistent après arrêt.

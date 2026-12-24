# EventHub · Node.js et TypeScript

Étape 05. La passerelle NestJS relie Supabase Auth, Accounts, Catalog et Booking. RabbitMQ transmet les changements du catalogue à Booking. La [conception complète](docs/conception-node/README.md) décrit les étapes futures.

## Démarrer

Docker Compose suffit. Depuis cette racine, lancer

```sh
docker compose up --build -d --wait
```

Ouvrir [la passerelle](http://localhost:8082/) ou [son état](http://localhost:8082/health/ready). La réponse est en JSON. Le frontend, le paiement, les billets et les notifications restent à implémenter. Les valeurs par défaut permettent une démo locale sans fichier de configuration. Voir [.env.example](.env.example) pour les surcharges. Conserver le même moteur Docker entre les commandes.

Seule la passerelle est publiée sur la boucle locale. La démo utilise Supabase Auth local par défaut. Garder les valeurs de démonstration hors production.

## Connexion et profils

Suivre le [guide Identity et Accounts](docs/conception-node/06-identity.md) pour créer un participant, obtenir son jeton dans TOKEN et tester les permissions. Le guide couvre aussi le premier administrateur et le mode hébergé.

## Catalogue

[Événements publics](http://localhost:8082/api/v1/events) · [Catégories](http://localhost:8082/api/v1/categories) · [Guide de création et de modération](docs/conception-node/07-catalog.md)

## Réserver

À l'initialisation, Booking insère un tarif de cinq places à 135 DH. Le stock persiste entre les démarrages. Cet exemple utilise les valeurs par défaut.

```sh
curl -i http://localhost:8082/api/v1/orders \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: 30d88929-5953-4cde-80d0-b8749041150a' \
  -d '{"event_id":"7301382b-042a-4900-a735-b45676036169","items":[{"ticket_type_id":"0d0e022f-075b-45e3-9672-d7376ae0e830","quantity":2}]}'
```

Une réponse 201 contient un identifiant et le montant 27000 centimes. Rejouer la même demande restitue la réponse initiale sans nouvelle retenue. Employer une nouvelle clé UUID pour une nouvelle commande. Pour consulter l’état courant, remplacer ID par l’identifiant reçu.

```sh
curl -H "Authorization: Bearer $TOKEN" http://localhost:8082/api/v1/orders/ID
```

La retenue passe de HELD à EXPIRED après 600 secondes par défaut. Un tarif inconnu, un stock insuffisant ou une clé réutilisée avec un contenu différent produit un conflit 409.

## Vérifier et arrêter

Le build Docker compile les sources, vérifie les contrats et lance les tests unitaires. Le test d’intégration utilise une ligne de stock distincte, adresse la passerelle par HTTP et contrôle directement la base via le réseau Compose. Il crée trois comptes de test locaux et vérifie les droits, la publication et la synchronisation du stock. Utiliser la pile isolée ci-dessous pour ne pas toucher au projet hébergé.

```sh
export AUTH_MODE=local GATEWAY_PORT=18082 COMPOSE_PROJECT_NAME=eventhub-catalog-qa
docker compose up --build -d --wait
docker compose run --rm --build integration
docker compose down
unset AUTH_MODE GATEWAY_PORT COMPOSE_PROJECT_NAME
```

Pour développer sans reconstruire les images, Node 22 ou supérieur et npm permettent de lancer `npm ci` puis `npm test`. Docker utilise Node 24. Le volume PostgreSQL reste disponible après arrêt.

| Dossier | Responsabilité |
|---|---|
| apps/gateway | Point d’entrée HTTP et vérification du participant via Accounts |
| services/accounts | Supabase Auth, profils, rôles et blocage |
| services/catalog | Événements, recherche, modération et publication RabbitMQ |
| services/booking | Domaine, cas d’usage, ports et adaptateur PostgreSQL |
| packages/contracts | Validation de la demande depuis le schéma OpenAPI |
| tests | Tests unitaires et concurrence |
| docs/conception-node | Cible, contrats et plan de réalisation |

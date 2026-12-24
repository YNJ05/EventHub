# Identity & Accounts

## Démo locale

Lancer `docker compose up --build -d --wait`. Supabase Auth (GoTrue) en local confirme automatiquement l'adresse. Utiliser uniquement des comptes fictifs. Cet exemple emploie curl depuis le terminal et un mot de passe de démonstration.

```sh
API=http://localhost:8082/api/v1
DATA='{"email":"salma@example.org","password":"Demo-EventHub-2026!"}'
curl -sS "$API/auth/register" -H 'Content-Type: application/json' -d "$DATA"
curl -sS "$API/auth/login" -H 'Content-Type: application/json' -d "$DATA"
```

À la deuxième exécution, la connexion suffit. Copier uniquement le champ access_token de la réponse de connexion à l'invite suivante dans Bash. Ne pas publier le jeton.

```sh
read -r -s -p "Jeton : " TOKEN
curl -sS "$API/me" -H "Authorization: Bearer $TOKEN"
curl -sS -X PATCH "$API/me" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"display_name":"Salma"}'
```

Le profil est créé à la première authentification vérifiée. La session locale expire après 30 minutes. Refaire la connexion pour en obtenir une autre. La passerelle demande à Accounts de vérifier chaque requête protégée. Accounts interroge /user chez Supabase et résout le profil via le couple fournisseur et identifiant externe. Les rôles et le blocage sont relus en base. Une panne du service d'identité rend les opérations privées indisponibles. Aucun mot de passe ni jeton de renouvellement n'est enregistré par Accounts.

## Premier administrateur

Créer un deuxième compte de démonstration avec une autre adresse et se connecter. Utiliser son champ user.id retourné par la connexion EventHub. Ce n'est pas l'identifiant externe Supabase. Seul l'opérateur Docker peut initialiser un administrateur par cette commande.

```sh
docker compose exec accounts node dist/services/accounts/src/admin.js UUID_DU_PROFIL
```

Avec le jeton de ce deuxième utilisateur dans ADMIN_TOKEN et l'identifiant du participant dans ID, tester les routes suivantes.

```sh
curl -sS "$API/admin/users" -H "Authorization: Bearer $ADMIN_TOKEN"
curl -sS -X POST "$API/admin/users/$ID/block" -H "Authorization: Bearer $ADMIN_TOKEN"
curl -sS -X POST "$API/admin/users/$ID/unblock" -H "Authorization: Bearer $ADMIN_TOKEN"
curl -sS "$API/admin/users/$ID/role" -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' -d '{"role":"organizer"}'
```

Le rôle initial est attendee. Le passage à organizer retire l'accès participant à Booking. Rétablir attendee pour réserver. Les routes d'administration ne modifient pas un administrateur. Le blocage est applicatif et ne supprime pas le compte Supabase. Une commande d'autrui renvoie 404. Les anciennes commandes du jeton partagé restent sans propriétaire et ne sont attribuées à personne.

## Activer le fournisseur hébergé

Configurer dans .env AUTH_MODE=hosted, SUPABASE_URL avec l'origine HTTPS du projet et SUPABASE_PUBLISHABLE_KEY avec sa clé sb_publishable_. Ne jamais utiliser une clé secrète ou service_role. Relancer Compose et vérifier /health/ready. La disponibilité vérifie /settings. Elle ne prouve pas qu'une connexion utilisateur réussit.

Si la confirmation par e-mail est activée, utiliser une adresse autorisée, valider le lien puis se connecter. Conserver une preuve anonymisée de GET /me. Le choix du fournisseur est explicite. Il n'y a aucun repli automatique vers le fournisseur local. Les conteneurs locaux restent dans la pile pour la démo. Les profils locaux et hébergés sont séparés. Le mode hébergé externalise uniquement l'identité, les données Accounts et Booking restent locales.

## Validation

En mode local, lancer `docker compose run --rm --build integration`. Le scénario utilise trois comptes fictifs aléatoires. Il donne temporairement les droits administrateur au second dans la base Accounts locale puis les retire. Les comptes de test persistent. Les commandes de test et leur quota sont supprimés. Ne pas exécuter sur des données de production.

Le test vérifie les jetons invalides, les changements de profil, le refus d'auto-promotion, le blocage avec un jeton existant, le changement de rôle, l'isolation des commandes et la concurrence. Le profil public ne peut modifier que display_name. Pour un hébergement complet, prévoir notamment TLS, des secrets propres à chaque environnement, une limitation des tentatives de connexion sur la passerelle et une politique de renouvellement des sessions.

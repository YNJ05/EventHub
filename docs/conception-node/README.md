# EventHub · Dossier de conception TypeScript

La racine de travail est le dossier EventHub qui contient ce document sous docs/conception-node. Cette conception décrit la cible. Le [README principal](../../README.md) documente la tranche Node.js exécutable.

1. [Architecture et alternatives](01-architecture.md) — pourquoi sept services et comment réserver la dernière place.
2. [Plan de réalisation](02-realisation.md) — critères de passage, mesures et soutenance.
3. [Acteurs, C4 et cas d’utilisation](03-vues.md) — périmètre, responsabilités et traçabilité FR1–FR11.
4. [Modèle des données et séquences](04-donnees.md) — transactions, saga, contrôle, compensation et replay.
5. [Contrats et compatibilité](05-contrats.md) — [OpenAPI du parcours critique](openapi.yaml), [schéma des messages](messages.schema.json) et [exemple](payment-captured.json).

6. [Identity et Accounts](06-identity.md) — profils, accès et fournisseur hébergé.
7. [Catalog](07-catalog.md) — événements, tarifs, modération et synchronisation des capacités.

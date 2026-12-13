---
name: revue-pr
description: Revue de code d'une pull request de l'API Snow Companion (Express, Prisma, agent IA) avant fusion, avec les règles du projet. À proposer juste après l'ouverture d'une PR, ou quand on demande une revue, avant de proposer une fusion. Argument optionnel : numéro de PR, `--comment` pour publier les remarques sur la PR.
---

# Revue de PR (backend)

Revue d'une pull request de `snow-companion-backend` vers `main`. Ne fusionne jamais la PR : c'est l'utilisatrice qui décide.

## Cible

- Argument = numéro de PR → cette PR. Sans argument → la PR de la branche courante (`gh pr view --json number,url`), sinon le diff `origin/main...HEAD`.
- `--comment` dans les arguments → publier les remarques en commentaires sur la PR, **après** avoir montré la liste et obtenu un oui dans le chat.

## Déroulé

1. Lancer la skill intégrée `code-review` sur la cible, niveau `high` (sauf si un autre niveau est demandé).
2. Compléter avec les règles propres au projet ci-dessous (angle « conventions ») : ne signaler qu'une règle citée précisément et la ligne qui l'enfreint.
3. Lancer les vérifications et noter le résultat de chacune (réussi / échec avec la sortie utile) :
   - `npm run lint`
   - `npm run build` (compile TypeScript)
   - `npm test` (base `snow_companion_test` ; si elle est injoignable, le dire au lieu de conclure)
   - si `prisma/schema.prisma` change : une migration accompagne le changement, et `make prisma-generate` a été lancé
4. Rendre le résultat : les remarques par gravité, puis les vérifications, puis ce qui n'a pas pu être vérifié (appel Anthropic réel, déploiement…).

## Règles du projet à contrôler

Sources : `CLAUDE.md` du dépôt et `CLAUDE.md` racine (`../CLAUDE.md`) s'il est présent.

- Le `userId` vient toujours du JWT (`req.user`), jamais du body ni de la query.
- Aucun secret dans le code ni dans la doc ; les variables d'environnement passent par `env.ts` et figurent dans `.env.example`.
- Entrées validées par Zod (body, query, `:id`), longueurs bornées (mot de passe ≤ 72 octets pour bcrypt).
- Erreurs : jamais de `error.message` brut renvoyé au client.
- Agent IA : appel Anthropic annulable (`AbortController`), quota journalier respecté, pas de donnée variable (date, heure) dans le prompt système (casse le cache), historique coupé aux frontières de tour (pas de `tool_use` sans son `tool_result`).
- Données stations inventées ou non vérifiées (`activities`, `passes`, `description`…) : ne pas les présenter comme fiables.
- `fetch` externes avec timeout ; crons sans doublon en multi-instances.
- Interface, commentaires et doc en **français**.
- Tests ajoutés ou mis à jour pour le comportement modifié.

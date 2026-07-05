# CLAUDE.md

Ce fichier fournit du contexte à Claude Code pour travailler dans ce dépôt.

## Projet

La Crypte du Comte Rigobert — serveur Node/Express de jeu de rôle textuel coopératif piloté par un Maître du Jeu (MJ) IA via l'API Anthropic (`@anthropic-ai/sdk`). Les joueurs se connectent via navigateur sur `http://localhost:3000/<id_joueur>`, synchronisés en temps réel via SSE (`/events`).

## Fichiers clés

- `server.js` — routes HTTP/SSE, boucle de partie (`maybeStartGame`, `/action`, `/roll`).
- `gm.js` — appels à l'API Anthropic (`askGM`, `openingNarration`), construction du system prompt, parsing des balises de réponse (`[PV:...]`, `[JET D20 REQUIS]`, `[FIN]`).
- `game-state.js` — état de la partie en RAM (`gameState`), reset/setup/restore.
- `db.js` — persistance SQLite (`data/saves.db`, ignoré par git) des sauvegardes manuelles et de l'autosave.
- `scenario.js` — scénarios et classes de personnages, en dur.

## Coût token du MJ IA

Le MJ envoie à chaque tour `system` (règles + scénario + joueurs) + tout `gameState.history` + le nouveau message du joueur. Deux mécanismes limitent le coût, tous deux dans `gm.js` :

- **Prompt caching** (`askGM`/`openingNarration`) : le dernier message de chaque requête porte `cache_control: {type: "ephemeral"}`, ce qui met en cache le préfixe (system + historique) pour les tours suivants (~10% du tarif au lieu du plein tarif). Vérifiable via les logs `[CACHE] lecture=... ecriture=... plein_tarif=...`. Le cache expire après 5 min d'inactivité, et le minimum cachable est d'environ 2048 tokens pour `claude-sonnet-4-6` — les tout premiers tours d'une partie ne déclenchent donc pas de cache, c'est normal.
- **Condensation de l'historique** (`maybeCondenseHistory()`) : au-delà de `HISTORY_CONDENSE_AT` (24) messages, les plus anciens sont résumés par un appel Claude dédié et stockés dans `gameState.historySummary`, puis retirés de `gameState.history` (qui redescend à `HISTORY_KEEP_RECENT`, 16). Le résumé est injecté dans le system prompt (`buildSystemPrompt()`). Modifier `historySummary` invalide le cache du point précédent, mais seulement lors d'une condensation (occasionnel), pas à chaque tour.

## Conventions

- Les commentaires et messages de code sont en français, comme le reste du projet.
- Ne pas committer `data/saves.db` (déjà dans `.gitignore`).

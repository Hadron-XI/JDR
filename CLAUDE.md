# CLAUDE.md

Ce fichier fournit du contexte à Claude Code pour travailler dans ce dépôt.

## Projet

La Crypte du Comte Rigobert — jeu de rôle textuel coopératif multijoueur (1-6 joueurs), local, où un Maître du Jeu (MJ) 100 % IA (Claude, via `@anthropic-ai/sdk`) improvise la narration, arbitre les jets de dés et gère les points de vie en temps réel. Ton volontairement absurde/comique (nécromancien raté, gobelins pleurnichards, etc.), scénarios en dur avec une durée cible de 20-25 min.

Usage prévu : un hôte lance le serveur sur sa machine (`npm start`), configure la partie depuis une page admin, puis partage une URL par joueur à ses amis sur le même réseau local. Pas de compte, pas d'auth — le "joueur" est juste un slug dans l'URL.

## Stack technique

- **Runtime** : Node.js ≥ 22.5 (requis pour `node:sqlite`, module natif utilisé sans dépendance externe type `sqlite3`/`knex`).
- **Serveur** : Express 4, CommonJS (`type: "commonjs"`). Pas de framework front (pas de React/Vue) — HTML/CSS/JS vanilla servis statiquement.
- **IA** : `@anthropic-ai/sdk` (^0.27.0), modèle `claude-sonnet-4-6` (constante `MODEL` dans `gm.js`).
- **Persistance** : `better-sqlite3` en dépendance déclarée dans `package.json`, mais `db.js` utilise en réalité `node:sqlite` (`DatabaseSync`), le module SQLite natif de Node — pas d'ORM, requêtes préparées brutes.
- **Temps réel** : Server-Sent Events (SSE) via une route `/events` custom (pas de socket.io/ws) — connexion unidirectionnelle serveur→clients, les actions joueurs remontent en HTTP POST classique.
- **État de partie** : un unique objet `gameState` en RAM (singleton mutable), pas de session par requête — un seul serveur = une seule partie active à la fois.
- **Config** : `dotenv`, variables dans `.env` (`ANTHROPIC_API_KEY`, `PORT`).

## Architecture / flux de données

1. L'hôte ouvre `/admin` → configure joueurs (nom + classe) et scénario → `POST /admin/setup` construit les objets joueurs et appelle `setupPlayers()` (`game-state.js`).
2. Chaque joueur ouvre l'URL `/<id_joueur>` renvoyée par le setup (slug du nom) → `public/index.html` + `game.js`, qui ouvre une connexion `EventSource` sur `/events?player=<id>`.
3. Dès que **tous** les joueurs configurés sont connectés en SSE, `maybeStartGame()` (`server.js`) se déclenche automatiquement : appelle `openingNarration()` (`gm.js`) et diffuse (`broadcast()`) la narration d'ouverture à tous les clients.
4. Un joueur envoie une action texte (`POST /action`) → `askGM()` construit le prompt (system + historique + action) → réponse Claude parsée (`parseTags`) pour en extraire PV/jets requis/fin de partie → diffusion SSE à tous (`gm_message`, `hp_update`, `roll_requested`, `game_over`).
5. Si le MJ a demandé un jet (`[JET D20 REQUIS]`), le client lance un d20 côté front (`game.js`) et `POST /roll` renvoie le résultat à `askGM()` sans nouvelle saisie texte du joueur.
6. Verrou global `processing` (booléen module-level dans `server.js`) : une seule requête au MJ à la fois, un `429` est renvoyé si un tour est déjà en cours — évite les appels concurrents qui corrompraient `gameState.history`.
7. Sauvegardes manuelles/auto (`db.js`, table `saves` en SQLite) capturent un `structuredClone(gameState)` complet ; la restauration (`restoreState()`) réinjecte cet état et remet `started=false` pour laisser `maybeStartGame()` regérer la reconnexion.

## Fichiers clés

**Backend**
- `server.js` — app Express, toutes les routes HTTP (`/admin/*`, `/action`, `/roll`, `/events`, `/history`), gestion SSE (`clients` Map, `broadcast`/`send`), boucle de démarrage (`maybeStartGame`), timer d'autosave.
- `gm.js` — toute la logique IA : construction du system prompt (`buildSystemPrompt`, régénéré à chaque appel à partir de `gameState`), appels Claude (`askGM`, `openingNarration`), condensation d'historique (`maybeCondenseHistory`), parsing des balises de réponse (`parseTags` : `[PV:id:valeur]`, `[JET D20 REQUIS — Nom]`, `[FIN]`) et nettoyage pour affichage (`stripTags`).
- `game-state.js` — singleton `gameState` (RAM uniquement, pas de session multi-parties) ; `resetState` (garde la config joueurs, remet PV/vivant), `setupPlayers` (nouvelle partie), `restoreState` (depuis une sauvegarde). `saveState`/`loadState` sont des stubs no-op (logs seulement) — la vraie persistance passe par `db.js`, pas par ce module.
- `db.js` — SQLite via `node:sqlite` (`DatabaseSync`), fichier `data/saves.db` (ignoré par git, créé au premier lancement). Tables `saves` (sauvegardes horodatées, flag `is_autosave`) et `settings` (config autosave : activé/intervalle). Autosave pilotée par un `setInterval` dans `server.js` (`applyAutosaveConfig`/`performAutosave`).
- `scenario.js` — données statiques : `SCENARIOS` (2 scénarios : "crypte-rigobert", "mines-gromboblik", chacun avec `gmPrompt` dédié au MJ + `intro`/`objective`/`victoryMessage` pour les joueurs) et `CLASSES` (5 classes jouables avec stats D&D-like, PV, faille comique `flaw`).

**Frontend** (`public/`, vanilla JS, pas de bundler/build step)
- `admin.html` / `admin.js` (~424 lignes) — formulaire de setup (nombre de joueurs, nom+classe, choix du scénario), affichage des URLs à distribuer, gestion des sauvegardes (liste/charger/supprimer) et de la config autosave. Consomme `/api/classes`, `/api/scenarios`, `/admin/*`.
- `index.html` / `game.js` (~384 lignes) — interface joueur : fil de narration (`appendEntry`), cartes joueurs avec PV (`renderPlayers`/`updateHP`), connexion SSE (`EventSource`), formulaire d'action (`POST /action`), bouton de jet de dé (`POST /roll`), panneau d'historique brut (`GET /history`, avec nettoyage des balises côté client via `stripHistoryTags`).
- `style.css` — thème visuel unique partagé par les deux pages.

## Coût token du MJ IA

Le MJ envoie à chaque tour `system` (règles + scénario + joueurs) + tout `gameState.history` + le nouveau message du joueur. Deux mécanismes limitent le coût, tous deux dans `gm.js` :

- **Prompt caching** (`askGM`/`openingNarration`) : le dernier message de chaque requête porte `cache_control: {type: "ephemeral"}`, ce qui met en cache le préfixe (system + historique) pour les tours suivants (~10% du tarif au lieu du plein tarif). Vérifiable via les logs `[CACHE] lecture=... ecriture=... plein_tarif=...`. Le cache expire après 5 min d'inactivité, et le minimum cachable est d'environ 2048 tokens pour `claude-sonnet-4-6` — les tout premiers tours d'une partie ne déclenchent donc pas de cache, c'est normal.
- **Condensation de l'historique** (`maybeCondenseHistory()`) : au-delà de `HISTORY_CONDENSE_AT` (24) messages, les plus anciens sont résumés par un appel Claude dédié et stockés dans `gameState.historySummary`, puis retirés de `gameState.history` (qui redescend à `HISTORY_KEEP_RECENT`, 16). Le résumé est injecté dans le system prompt (`buildSystemPrompt()`). Modifier `historySummary` invalide le cache du point précédent, mais seulement lors d'une condensation (occasionnel), pas à chaque tour.

## Conventions

- Les commentaires et messages de code sont en français, comme le reste du projet.
- Ne pas committer `data/saves.db` (déjà dans `.gitignore`).

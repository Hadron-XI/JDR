# CLAUDE.md

Ce fichier fournit du contexte à Claude Code pour travailler dans ce dépôt.

## Projet

La Crypte du Comte Rigobert — jeu de rôle textuel coopératif multijoueur (1-6 joueurs), local, où un Maître du Jeu (MJ) 100 % IA (Claude, via `@anthropic-ai/sdk`) improvise la narration, arbitre les jets de dés et gère les points de vie en temps réel. Ton volontairement absurde/comique (nécromancien raté, gobelins pleurnichards, etc.).

Le projet supporte désormais **deux systèmes de jeu** en parallèle (voir `docs/adr/systemes_jeu_multiples/`) :
- **Système léger** (`systems/leger/`) : règles maison, résolution 100 % arbitrée par le MJ IA (d20 flat, pas de niveaux), scénarios en dur dans `scenario.js`, parties courtes (20-25 min) avec personnages jetables.
- **D&D 5E SRD** (`systems/dnd5e/`) : classes/sorts/monstres/objets issus du contenu SRD (OGL 1.0a), personnages persistants avec montée de niveau, et résolution numérique calculée côté serveur (attaques, dégâts, jets de sauvegarde, initiative) — le MJ IA reçoit des résultats déjà déterminés à mettre en scène plutôt qu'à arbitrer.

Usage prévu : un hôte lance le serveur sur sa machine (`npm start`), configure la partie depuis une page admin (`/admin`), puis partage une URL par joueur à ses amis sur le même réseau local. Pas de compte, pas d'auth — le "joueur" est juste un slug dans l'URL.

## Stack technique

- **Runtime** : Node.js ≥ 22.5 (requis pour `node:sqlite`, module natif utilisé sans dépendance externe type `sqlite3`/`knex`).
- **Serveur** : Express 4, CommonJS (`type: "commonjs"`). Pas de framework front (pas de React/Vue) — HTML/CSS/JS vanilla servis statiquement.
- **IA** : MJ abstrait derrière un contrat commun `complete({systemBlocks, messages, maxTokens})` (`mj-providers/`, voir plus bas) — `@anthropic-ai/sdk` (^0.27.0, modèle `claude-sonnet-4-6`) par défaut, ou Ollama local/distant sur le réseau en alternative, choix par partie depuis `/admin`.
- **Persistance** : `better-sqlite3` en dépendance déclarée dans `package.json`, mais `db.js` utilise en réalité `node:sqlite` (`DatabaseSync`), le module SQLite natif de Node — pas d'ORM, requêtes préparées brutes.
- **Upload** : `multer` pour les portraits de personnage (`POST /admin/campaigns/:id/characters/create`), stockés dans `public/uploads/`.
- **Temps réel** : Server-Sent Events (SSE) via une route `/events` custom (pas de socket.io/ws) — connexion unidirectionnelle serveur→clients, les actions joueurs remontent en HTTP POST classique.
- **État de partie** : un unique objet `gameState` en RAM (singleton mutable), pas de session par requête — un seul serveur = une seule partie active à la fois.
- **Config** : `dotenv`, variables dans `.env` (`ANTHROPIC_API_KEY`, `PORT`).

## Architecture / flux de données

### Démarrage d'une partie

1. L'hôte ouvre `/admin` → deux chemins possibles :
   - **Système léger** : configure joueurs (nom + classe) et scénario → `POST /admin/setup` construit les objets joueurs et appelle `setupPlayers()` (`game-state.js`).
   - **D&D 5E** : sélectionne/crée une campagne (`campaigns/<id>.js`), importe des personnages pré-générés ou en crée via `public/character-creator.html` (`POST /admin/campaigns/:id/characters/import` ou `/characters/create`), puis démarre/reprend la campagne (`POST /admin/campaigns/:id/resume`) qui appelle `loadCampaign()` (`game-state.js`) — celle-ci bascule `gameState.systemId = "dnd5e"`.
2. Chaque joueur ouvre l'URL `/<id_joueur>` renvoyée par le setup (slug du nom) → `public/index.html` + `game.js`, qui ouvre une connexion `EventSource` sur `/events?player=<id>`.
3. Dès que **tous** les joueurs configurés sont connectés en SSE, `maybeStartGame()` (`server.js`) se déclenche automatiquement : appelle `openingNarration()` (`gm.js`) et diffuse (`broadcast()`) la narration d'ouverture à tous les clients (ou un message de reprise si l'historique existe déjà, cas d'une campagne relancée).

### Boucle de jeu

4. Un joueur envoie une action texte (`POST /action`) → `askGM()` construit le prompt (system + historique + action) → réponse Claude parsée (`parseTags`) pour en extraire PV/jets requis/objets/fin de partie, et en D&D 5E des balises de combat (`[COMBAT DEBUT:...]`, `[CIBLE:...]`, `[ZONE:...]`, `[ETAT:...]`, etc.) → diffusion SSE à tous.
5. Si le MJ a demandé un jet (`[JET D20 REQUIS]` ou, en D&D 5E, `[JET DE COMPÉTENCE — Nom : id DD N]`), le client lance un d20 côté front (`game.js`) et `POST /roll` renvoie le résultat à `askGM()` sans nouvelle saisie texte du joueur.
6. Verrou global `processing` (booléen module-level dans `server.js`) : une seule requête au MJ à la fois, un `429` est renvoyé si un tour est déjà en cours — évite les appels concurrents qui corrompraient `gameState.history`.
7. Sauvegardes manuelles/auto (`db.js`, table `saves`, système léger) capturent un `structuredClone(gameState)` complet ; la restauration (`restoreState()`) réinjecte cet état et remet `started=false`. Les campagnes D&D 5E ont leur propre persistance incrémentale (tables `campaigns`/`campaign_characters`, voir plus bas) plutôt qu'un snapshot complet.

### Combat (D&D 5E uniquement)

Le système léger reste entièrement narratif (aucun état de combat). En D&D 5E, `gameState.combat` est une machine à états gérée par `game-state.js` (`startCombat`, `advanceTurn`, `endCombat`, `applyCombatDamage`, `resolveDeathSave`...) :
- Le MJ IA déclenche un combat via `[COMBAT DEBUT:id_monstre:quantite,...]`, désigne des cibles/zones via `[CIBLE:...]`/`[CIBLES:...]`/`[ZONE:...]` et des soins/effets via `[CIBLES SOIN:...]`/`[ETAT:...]` — voir le contrat détaillé dans `systems/dnd5e/index.js#buildRulesPromptFragment`.
- Le serveur (`gm.js` : `resolvePlayerAttack`, `resolvePlayerSpellSave`, `resolveMonsterAreaSave`, `resolvePlayerSpellHeal`, `resolveMonsterTurn`...) calcule tous les chiffres (jets d'attaque, dégâts, sauvegardes, CA, initiative) à partir de `systems/dnd5e/rules-engine.js` — le MJ ne fait que narrer les résultats déjà déterminés.
- Chaque changement d'état diffuse un événement SSE `combat_update` avec `gameState.combat` complet.

### Événements SSE diffusés (`server.js`)

`game_start`, `gm_message`, `hp_update`, `roll_requested`, `dice_roll`, `game_over`, `combat_update`, `item_offer`/`item_offer_declined`, `level_up_available`/`level_up_resolved`, `player_action` (écho de l'action d'un joueur aux autres clients).

## Fichiers clés

**Backend**
- `server.js` (~2500 lignes) — app Express, toutes les routes HTTP (`/admin/*`, `/api/*`, `/action*`, `/roll`, `/rest`, `/level-up`, `/events`, `/history`), gestion SSE (`clients` Map, `broadcast`/`send`), boucle de démarrage (`maybeStartGame`), timer d'autosave, upload de portraits (`multer`).
- `gm.js` (~1300 lignes) — toute la logique IA : construction du system prompt en `systemBlocks` (`buildSystemPrompt`, qui aiguille vers `buildLegerSystemPrompt` ou `buildDnd5eSystemStableBlock`/`buildDnd5eSystemVolatileBlock` selon `gameState.systemId`), appels au fournisseur MJ actif via `mj-providers/` (`askGM`, `openingNarration`, `resolveMonsterTurn` — résolu par `gameState.mjProviderId`), condensation d'historique (`maybeCondenseHistory`, toujours via Claude quel que soit le fournisseur actif), résolution des mécaniques D&D 5E (`resolvePlayerAttack`, `resolvePlayerSpellSave`, `resolveMonsterTurn`, `resolveGenericSkillCheck`...), parsing des balises de réponse (`parseTags`) et nettoyage pour affichage (`stripTags`).
- `mj-providers/` — contrat commun `complete({systemBlocks, messages, maxTokens}) -> {text, usage}` pour découpler `gm.js` du fournisseur MJ actif (voir `docs/plans/integration-mj-local-ollama.md`) : `anthropic.js` (SDK officiel, seul fournisseur à exploiter `cache_control`), `ollama.js` (`POST {OLLAMA_BASE_URL}/api/chat`, jamais `message.thinking`), `index.js` (résolution par id + `GET /api/mj-providers`). Choix persisté dans `settings` (`db.js`, clé `mj_provider`) et figé pour la durée de la partie dans `gameState.mjProviderId`, comme `systemId`.
- `game-state.js` (~820 lignes) — singleton `gameState` (RAM uniquement) ; `resetState`/`setupPlayers` (système léger), `loadCampaign`/`restoreState` (D&D 5E), machine à états de combat (`startCombat`, `advanceTurn`, `endCombat`, `applyCombatDamage`, `resolveDeathSave`), calcul de CA/arme équipée, détection de montée de niveau (`checkLevelUp`). `saveState`/`loadState` sont des stubs no-op — la vraie persistance passe par `db.js`.
- `db.js` — SQLite via `node:sqlite` (`DatabaseSync`), fichier `data/saves.db` (ignoré par git, créé au premier lancement). Tables `saves`/`settings` (système léger, autosave) et `campaigns`/`campaign_characters` (persistance incrémentale D&D 5E : personnages, XP, inventaire, statut de campagne).
- `scenario.js` — scénarios du système léger (`SCENARIOS`, actuellement 2 : "crypte-rigobert", "mines-gromboblik"). Les classes/objets du système léger ont été déplacés dans `systems/leger/`.
- `systems/leger/index.js` — contrat du système léger : `CLASSES` et `ITEMS` (déplacés tels quels depuis l'ancien `scenario.js`) + `buildRulesPromptFragment()`. Aucune résolution en code, tout est délégué au MJ IA.
- `systems/dnd5e/` — contrat du système D&D 5E :
  - `data/` — données SRD statiques importées (`index.js` fait un chargement paresseux par catégorie depuis les JSON : `classes`, `levels/`, `spells`, `monsters`, `equipment`, `magic-items`, `feats`, `backgrounds`, `conditions`, `skills`, `ability-scores`, `damage-types`, `invocations`, `starting-gold`, `meta`).
  - `rules-engine.js` — calcul des jets d'attaque/dégâts/sauvegardes/CA/initiative.
  - `character-builder.js` — validation de création de personnage (point-buy, budget d'équipement).
  - `resources.js` / `bonus-actions.js` / `condition-effects.js` — ressources de classe à charges (ex. Châtiment Divin, Arcanums Mystiques), actions bonus, effets de conditions/buffs actifs en combat.
  - `validate-character-import.js` — validation d'un import de personnage (JSON externe) avant persistance.
  - `index.js` — point d'entrée du contrat système (`getClasses`, `getItems`, `getSpells`, `getMonsters`, `buildRulesPromptFragment`) + normalisation du catalogue d'objets (fusion `equipment.json`/`magic-items.json` en une forme commune consommée par le client).
- `campaigns/` — une campagne D&D 5E = un fichier JS (`campaigns/<id>.js`, schéma illustré par `_exemple.js` : `pregens`, `gmPrompt`, `system: "dnd5e"`) ou un import JSON de personnage (`*-test-import.json`), écrits à la main (pas d'interface graphique dédiée à l'écriture de campagne).
- `scripts/import-srd.js` — script ponctuel (`npm run import:srd`) qui régénère `systems/dnd5e/data/*.json` depuis le dataset ouvert `5e-bits/5e-database` (SRD sous OGL 1.0a). Ne tourne jamais en jeu.
- `docs/adr/` — décisions d'architecture par phases, notamment `systemes_jeu_multiples/` (fondation multi-systèmes, combat, ressources de classe, conditions, montée de niveau...) et `creations-et-niveaux/` (création de personnage, moteur de jets de compétence). À consulter pour le detail du contrat de balises MJ ↔ serveur avant de le modifier.

**Frontend** (`public/`, vanilla JS, pas de bundler/build step)
- `admin.html` / `admin.js` (~780 lignes) — formulaire de setup système léger, sélection/création de campagne D&D 5E, import ou création de personnage (lien vers `character-creator.html`), affichage des URLs à distribuer, gestion des sauvegardes et de la config autosave. Consomme `/api/classes`, `/api/scenarios`, `/api/systems`, `/api/campaigns`, `/admin/*`.
- `character-creator.html` / `character-creator.js` (~720 lignes) — éditeur de création de personnage D&D 5E (choix de classe/background/caractéristiques en point-buy ou tableau standard, équipement de départ, portrait). La validation qui fait foi reste serveur (`character-builder.js` via `POST /admin/campaigns/:id/characters/create`) — ce fichier ne fait qu'un doublon d'affichage.
- `index.html` / `game.js` (~1900 lignes) — interface joueur : fil de narration, cartes joueurs avec PV, panneau de combat (initiative, cibles, effets actifs), panneau sorts/ressources de classe et inventaire (équiper/donner/consommer/utiliser), connexion SSE (`EventSource`), formulaire d'action (`POST /action`), bouton de jet de dé (`POST /roll`), panneau d'historique brut (`GET /history`).
- `style.css` — thème visuel unique partagé par les pages.

## Coût token du MJ IA

Le MJ envoie à chaque tour `system` (règles + scénario/campagne + joueurs) + tout `gameState.history` + le nouveau message du joueur. Deux mécanismes limitent le coût, tous deux dans `gm.js` :

- **Prompt caching** (`askGM`/`openingNarration`) : le dernier message de chaque requête porte `cache_control: {type: "ephemeral"}`, ce qui met en cache le préfixe (system + historique) pour les tours suivants (~10% du tarif au lieu du plein tarif). Vérifiable via les logs `[CACHE] lecture=... ecriture=... plein_tarif=...`. Le cache expire après 5 min d'inactivité, et le minimum cachable est d'environ 2048 tokens pour `claude-sonnet-4-6` — les tout premiers tours d'une partie ne déclenchent donc pas de cache, c'est normal.
- **Condensation de l'historique** (`maybeCondenseHistory()`) : au-delà de `HISTORY_CONDENSE_AT` (24) messages, les plus anciens sont résumés par un appel Claude dédié et stockés dans `gameState.historySummary`, puis retirés de `gameState.history` (qui redescend à `HISTORY_KEEP_RECENT`, 16). Le résumé est injecté dans le system prompt (`buildSystemPrompt()`). Modifier `historySummary` invalide le cache du point précédent, mais seulement lors d'une condensation (occasionnel), pas à chaque tour.

Important : le catalogue D&D 5E (classes/sorts/monstres/objets, jusqu'à ~1,3 Mo pour les monstres) n'est **jamais** inliné en entier dans le prompt — voir la remarque de conception dans `docs/adr/systemes_jeu_multiples/01-phase-1-fondation-donnees-regles.md`. Le MJ IA ne reçoit que les identifiants pertinents au cas par cas.

## Conventions

- Les commentaires et messages de code sont en français, comme le reste du projet.
- Ne pas committer `data/saves.db` (déjà dans `.gitignore`).
- Avant de modifier le contrat de balises MJ ↔ serveur (combat, sorts, ressources) ou le schéma d'une campagne, consulter l'ADR de phase correspondante dans `docs/adr/systemes_jeu_multiples/`.

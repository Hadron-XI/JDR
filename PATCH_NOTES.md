# Patch Notes — La Crypte du Comte Rigobert

---

## v0.3 — 2026-04-14 : Panneau historique (log) sur la page joueur

### Backend — `server.js`
- Ajout de `GET /history` : retourne `gameState.history` en JSON (liste brute des échanges `{role, content}` avec Claude).

### Frontend — `public/index.html`
- Ajout du bouton **📜 Log** dans le footer.
- Ajout du panneau latéral `<aside id="history-panel">` (drawer) et de son overlay.

### Frontend — `public/game.js`
- `openHistoryPanel()` / `closeHistoryPanel()` — ouverture via le bouton Log, fermeture via ✕ ou clic sur l'overlay.
- `loadHistory()` — interroge `GET /history` à chaque ouverture du panneau.
- `maybeRefreshHistory()` — rafraîchit le contenu si le panneau est ouvert après chaque événement `gm_message`.
- `renderHistory()` — formate chaque entrée de l'historique :
  - Messages `assistant` (MJ) : balises techniques supprimées (`[PV:...]`, `[JET D20...]`, `[FIN]`).
  - Messages `user` joueur : pied de page `[PV actuels…]` retiré, nom et classe extraits pour le label.
  - Messages `user` système (entre crochets) : affichés en italique centré.
- `stripHistoryTags()` — équivalent client-side de la fonction serveur `stripTags()`.
- Événement `reset` : contenu du panneau vidé.

### Frontend — `public/style.css`
- Drawer fixe à droite (360 px), masqué par défaut (`right: -380px`), ouverture par transition CSS.
- Overlay semi-transparent derrière le panneau.
- Responsive mobile : panneau en pleine largeur (`100vw`).

---

## v0.2 — 2026-04-13 : Persistance SQLite & gestion des sauvegardes

### Infrastructure
- **Nouveau module `db.js`** : couche de persistance SQLite via le module natif `node:sqlite` (Node.js ≥ 22.5). Crée automatiquement `data/saves.db` au premier démarrage.
- **Base de données** : deux tables — `saves` (sauvegardes nommées + autosave) et `settings` (configuration de l'autosave).

### Backend — `game-state.js`
- Ajout de `restoreState(savedState)` : remplace intégralement l'état en mémoire depuis une sauvegarde, avec `started = false` pour forcer la reconnexion des joueurs.

### Backend — `server.js`
Nouvelles routes :

| Méthode  | Route                    | Description                                          |
|----------|--------------------------|------------------------------------------------------|
| GET      | `/admin/saves`           | Liste toutes les sauvegardes                         |
| POST     | `/admin/saves`           | Crée une sauvegarde manuelle `{ name }`              |
| POST     | `/admin/saves/:id/load`  | Charge une sauvegarde et notifie tous les clients    |
| DELETE   | `/admin/saves/:id`       | Supprime une sauvegarde                              |
| GET      | `/admin/autosave`        | Lit la configuration de l'autosave                  |
| POST     | `/admin/autosave`        | Met à jour la configuration `{ enabled, intervalMinutes }` |

- **Timer d'autosave** : `applyAutosaveConfig()` démarre/arrête un `setInterval` selon la configuration stockée en base. `performAutosave()` crée ou met à jour un unique slot d'autosave si une partie est en cours.
- **Reprise de partie** : `maybeStartGame()` détecte si un historique Claude existe déjà. Si oui, un message narratif de reprise est broadcasté au lieu de lancer `openingNarration()`.

### Frontend — `public/admin.html` + `public/admin.js`
- **Section "Sauvegardes"** : champ de nom + bouton "Sauvegarder", liste des sauvegardes avec badge auto/manuel, date de mise à jour, boutons Charger et Supprimer.
- **Section "Sauvegarde automatique"** : switch d'activation, champ fréquence (1–60 min), label d'état mis à jour en temps réel.

---

## v0.1 — 2026-04-12 : Page d'administration & joueurs dynamiques

### Infrastructure
- Suppression des joueurs codés en dur (`simil` / `nathan`).
- Les URLs joueurs sont générées dynamiquement à la configuration de la partie.

### Backend — `scenario.js`
- Suppression de `CHARACTERS` (personnages fixes).
- Ajout de `CLASSES` : 5 classes jouables (Barbare, Mage, Rôdeur, Paladin, Voleur) avec statistiques, PV et faille comique.

### Backend — `game-state.js`
- `players` démarre vide — peuplé uniquement par `setupPlayers()`.
- Ajout de `setupPlayers(configs)` : initialise une nouvelle partie depuis les choix de l'admin.
- `resetState()` conserve la configuration des joueurs et remet les PV à leur maximum.
- Ajout de `PLAYER_COLORS` : palette de 6 couleurs assignées aux joueurs dans l'ordre.

### Backend — `server.js`
Nouvelles routes :

| Méthode | Route             | Description                                               |
|---------|-------------------|-----------------------------------------------------------|
| GET     | `/admin`          | Page d'administration                                     |
| GET     | `/admin/status`   | Statut JSON de la partie                                  |
| GET     | `/api/classes`    | Liste des classes disponibles                             |
| POST    | `/admin/setup`    | Configure les joueurs `{ players: [{name, classId}] }`    |
| GET     | `/:player`        | Page joueur dynamique (remplace `/simil` et `/nathan`)    |

- `maybeStartGame()` attend que **tous** les joueurs configurés soient connectés (au lieu de deux joueurs fixes).
- Ajout de `toSlug()` : convertit un nom en identifiant URL-safe (`Jean-Paul` → `jean-paul`).
- `/` redirige vers `/admin`.

### Backend — `gm.js`
- Remplacement du prompt système fixe par `buildSystemPrompt()` : génère le prompt à partir des joueurs réels (noms, classes, stats, failles).
- `userMessage` inclut les PV de tous les joueurs dynamiquement.
- `parseTags()` adapté : parsing de `[PV:id:X]` sur les IDs dynamiques, recherche du joueur par nom pour `[JET D20 REQUIS — NomJoueur]`.

### Frontend — `public/index.html`
- Suppression des deux `<article class="player">` codés en dur.
- Remplacement par `<section id="players-section">` vide, peuplé dynamiquement.

### Frontend — `public/game.js`
- `PLAYER_ID` extrait depuis `window.location.pathname` au lieu d'être hardcodé.
- `renderPlayers()` et `buildPlayerCard()` : construction dynamique des cartes joueurs depuis le snapshot SSE.
- Couleurs des cartes injectées via CSS variable `--player-color`.
- Titre de la page et label "Tu es…" mis à jour depuis les données du snapshot.

### Frontend — `public/style.css`
- Grille des cartes joueurs : `repeat(auto-fill, minmax(280px, 1fr))` pour supporter 1 à 6 joueurs.
- Couleur des noms de joueurs via `var(--player-color)` (suppression des règles `#card-simil` / `#card-nathan`).
- `.entry.simil` / `.entry.nathan` remplacés par `.entry.player` (couleur inline).

### Frontend — `public/admin.html` + `public/admin.js` (nouveaux fichiers)
- Formulaire de configuration : nombre de joueurs, nom et classe par joueur.
- Affichage des liens à partager après configuration, avec bouton "Copier".
- Bouton de réinitialisation de la partie.

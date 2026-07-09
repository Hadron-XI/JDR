# Démarrer le serveur — fiche rapide

## Prérequis

- **Node.js ≥ 22.5** (requis pour le module natif `node:sqlite` utilisé par `db.js`). Vérifier avec :
  ```bash
  node --version
  ```
- Une **clé API Anthropic** valide.

## 1. Installer les dépendances

```bash
npm install
```

## 2. Configurer les variables d'environnement

Le fichier `.env` existe déjà à la racine (non versionné). S'il faut le recréer :

```bash
cp .env.example .env
```

Puis éditer `.env` :

```
ANTHROPIC_API_KEY=sk-ant-...   # obligatoire, sinon le MJ ne pourra pas répondre
PORT=3000                      # optionnel, 3000 par défaut
```

## 3. Lancer le serveur

```bash
npm start          # lancement simple
npm run dev         # avec --watch (redémarre auto sur modif de fichier)
```

Le serveur affiche au démarrage :

```
🏰 La Crypte tourne sur http://localhost:3000
   Administration → http://localhost:3000/admin
```

Si `ANTHROPIC_API_KEY` est absente, un warning s'affiche mais le serveur démarre quand même (le MJ échouera juste à répondre).

## 4. Configurer une partie

1. Ouvrir **`http://localhost:3000/admin`**.
2. Choisir un scénario, le nombre de joueurs (1-6), leur nom et leur classe.
3. Valider → la page affiche une **URL par joueur** (`http://localhost:<PORT>/<nom-du-joueur>`) à distribuer.
4. Si le serveur est accessible sur le réseau local (pas juste `localhost`), remplacer l'hôte par l'IP locale de la machine hôte pour que les autres joueurs puissent se connecter depuis leurs propres appareils.

## 5. Démarrage automatique de la partie

Dès que **tous** les joueurs configurés ont ouvert leur URL (connexion SSE établie), la partie démarre automatiquement et le MJ génère la narration d'ouverture — pas de bouton "start" à cliquer.

## Reprendre une partie existante

- **Sauvegarde automatique** : configurable depuis `/admin` (activer/désactiver, intervalle en minutes).
- **Sauvegarde manuelle** : bouton dédié sur `/admin`, nommée par l'hôte.
- **Chargement** : depuis la liste des sauvegardes sur `/admin`, cliquer "Charger" — restaure l'état et notifie tous les clients connectés.

## Dépannage rapide

| Symptôme | Cause probable |
|---|---|
| `Error: node:sqlite` au lancement | Node < 22.5 — mettre à jour Node |
| Le MJ ne répond jamais / erreur API | `ANTHROPIC_API_KEY` manquante ou invalide dans `.env` |
| Page `/<joueur>` → "Joueur inconnu" | Partie pas encore configurée via `/admin`, ou nom mal orthographié dans l'URL |
| La partie ne démarre pas | Tous les joueurs configurés ne sont pas encore connectés (onglet fermé, réseau, etc.) |
| `data/saves.db` absent | Créé automatiquement au premier lancement, ignoré par git |

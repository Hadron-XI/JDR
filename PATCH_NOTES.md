Tout est en place. Voici ce qui a changé :

# Backend
scenario.js — CHARACTERS supprimé, remplacé par CLASSES (5 classes : Barbare, Mage, Rôdeur, Paladin, Voleur) avec stats, PV et faille comique pour chaque classe
game-state.js — players démarre vide, nouvelle fonction setupPlayers(), resetState() conserve la config des joueurs en remettant juste les PV à fond
server.js — GET /admin, GET /admin/status, GET /api/classes, POST /admin/setup ajoutés ; route /:player dynamique (en dernier pour ne pas intercepter les autres routes) ; maybeStartGame() attend maintenant tous les joueurs configurés
gm.js — buildSystemPrompt() génère le prompt à partir des joueurs réels ; parsing des balises [PV:id:X] et [JET D20 REQUIS — NomJoueur] adapté aux joueurs dynamiques


# Frontend
- public/index.html — cartes joueurs supprimées, remplacées par <section id="players-section"> vide
- public/game.js — PLAYER_ID lu depuis l'URL, cartes construites dynamiquement à la réception du snapshot, couleurs injectées via CSS variable --player-color
- public/style.css — grille en auto-fill / minmax(280px, 1fr) pour 1 à 6 joueurs, couleurs de cartes via --player-color
- public/admin.html` + `public/admin.js` — nouvelle page admin avec : sélecteur de nombre de joueurs, champs nom + classe par joueur, validation, affichage des liens avec bouton "Copier", bouton reset
    
# Flux d'utilisation
- L'admin ouvre : http://localhost:3000/admin
- Il choisit le nombre de joueurs, entre les noms et classes, clique "Configurer"
- Les liens (/prenom) apparaissent avec un bouton copier pour les partager
Quand tous les joueurs sont connectés, la partie démarre automatiquement
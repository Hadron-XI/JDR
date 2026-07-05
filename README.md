# DESCRIPTION
Le projet est un serveur de jeu de rôle collaboratif accessible via navigateur Web.

# INFRASTRUCTURE & FONCTIONNEMENT ACTUEL
 ## Infrastructure
 - Serveur NodeJS écoutant le port 3000.
 - Les joueurs se connectent sur le réseau local via une url du type : `http://localhost:3000/nom_du_joueur`.
 - ~~Les informations sur le déroulement de la partie sont stockées pour le moment dans la RAM ce qui fait que l'avancement des joueurs est perdu à chaque redémarrage du serveur.~~
 - Stockage des sauvegardes dans un fichier `data/saves.db` de manière manuelle sur la page d'administration et une sauvegarde automatique toutes les *(X)* minutes sur un emplacement.
 
 ## Fonctionnement
 - Le maître du jeu géré par l'IA de Claude AI via l'API d'Anthropic reçoit les informations données par les joueurs afin de diriger la partie selon le scénario prévu à l'avance dans les fichiers.
 - Les joueurs interagissent avec le maître du jeu via une zone de texte. Les messages sont synchronisés et tous les joueurs peuvent voir en temps réel les réponses des autres joueurs.
 - Les joueurs ont chacun une fiche possédant plusieurs statistiques afin de pouvoir réaliser des tests de compétences lors de la réalisation de tâches complexes (frapper une cible, lancer un sort, crocheter une porte, escalader, etc...). mais seul le résultat du dé brut compte et non pas la statistique de la fiche.
 
 ## Gestion du scénario
Le scénario est pour le moment fixe et stockée en dur dans un fichier "gm.js" au sein du projet. Il s'agit d'un scénario où le Comte Rigobert a volé la cloche du village et les aventuriers cherchent à la récupérer et arrêter le Comte.

---

# AMELIORATIONS FUTURES & NOUVELLES FONCTIONNALITES
 ## Infrastructure
 - **[ DONE ]** Ajouter une base de données pour pouvoir stocker de façon manuelle le scénario de base, la progression du scénario et des actions des joueurs en cas de fermeture du serveur.
 - Utiliser le module natif `node:sqlite` (disponible depuis Node.js 22.5, sans dépendance externe). Si Node < 22.5, se replier sur `better-sqlite3`.
 - Pouvoir ajouter, supprimer des joueurs en cours de partie.
 - **[ DONE ]** Pouvoir choisir le nombre de joueurs au début d'une partie.

 ## Système de Jeu
 - **[ DONE ]** ~~Configurer le nom des joueurs et créer des URL pour que les joueurs puissent se connecter.~~
 - **[ DONE ]** ~~Pouvoir choisir la classe que l'on veut jouer au début d'une partie.~~
 - Créer des fiches pour les personnages non-joueurs (PV, statistiques)
 - Créer différents états pour les situations possibles : Exploration (standard), Combat.
 - Mettre en place un système de degré de difficulté (DD) sur les tests demandés par le Maître du Jeu (MJ). 
 - Ajouter un système de combat :
    - Gérer les initiatives (Dé 20 + Sagesse) pour déterminer l'ordre des actions des joueurs et des personnages non-joueurs en combat.
    - Rendre les combats plus complexes avec des compétences.
 
 ## QoL
 - Afficher une petite animation quand le MJ est en train de réfléchir avec des termes et des référeneces à l'univers du jeu de rôle.
 
 ## Optimisations
 - **[ DONE ]** ~~Ajouter un résumé automatique de la scène actuelle lors du chargement d'une partie pour avoir le contexte plutôt que de demander. L'idée de copier les entrées saisies par les joueurs et le MJ afin d'éviter de devoir demander à l'IA et consommer une trop grosse quantité de tokens lors de sessions longues.~~ Implémenté dans `gm.js` via deux mécanismes complémentaires :
   - **Prompt caching Anthropic** : le dernier message envoyé au MJ à chaque tour porte un marqueur `cache_control`, ce qui permet de facturer ~10% du tarif normal pour tout le contexte (system + historique) déjà envoyé aux tours précédents, au lieu du plein tarif à chaque fois. Visible dans les logs serveur via les lignes `[CACHE] lecture=... ecriture=... plein_tarif=...`.
   - **Condensation automatique de l'historique** (`maybeCondenseHistory()`) : au-delà de 24 messages, les échanges les plus anciens sont résumés par un appel dédié à Claude et stockés dans `gameState.historySummary`, puis retirés de l'historique brut (qui redescend à 16 messages). Le résumé est réinjecté dans le system prompt du MJ pour conserver la cohérence narrative sur les parties longues.

--- 

# BUGS
Lors d'une demande de 2 jets de dés par le MJ, les jets de dés ne sont pas reconnus ou interprétés.
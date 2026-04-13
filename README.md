# DESCRIPTION
Le projet est un serveur de jeu de rôle collaboratif accessible via navigateur Web.

# INFRASTRUCTURE & FONCTIONNEMENT ACTUEL
 ## Infrastructure
 - Serveur NodeJS écoutant le port 3000.
 - Les joueurs se connectent sur le réseau local via une url du type : `http://localhost:3000/nom_du_joueur`.
 - Les informations sur le déroulement de la partie sont stockées pour le moment dans la RAM ce qui fait que l'avancement des joueurs est perdu à chaque redémarrage du serveur.
 ## Fonctionnement
 - Le maître du jeu géré par l'IA de Claude AI via l'API d'Anthropic reçoit les informations données par les joueurs afin de diriger la partie selon le scénario.
 - Les joueurs interagissent avec le maître du jeu via une zone de texte. Les messages sont synchronisés et tous les joueurs peuvent voir en temps réel les réponses des autres joueurs.
 - Les joueurs ont chacun une fiche possédant plusieurs statistiques afin de pouvoir réaliser des tests de compétences lors de la réalisation de tâches complexes (frapperune cible, lancer un sort, crocheter une porte, escalader, etc...).
 ## Gestion du scénario
Le scénario est pour le moment fixe et stockée en dur dans un fichier "gm.js" au sein du projet. Il s'agit d'un scénario où le Comte Rigobert a volé la cloche du village et les aventuriers cherchent à la récupérer et arrêter le Comte.

# AMELIORATIONS FUTURES & NOUVELLES FONCTIONNALITES
 ## Infrastructure
 - Ajouter une base de données pour pouvoir stocker de façon manuelle le scénario de base, la progression du scénario et des actions des joueurs en cas de fermeture du serveur.
   - Utiliser le module natif `node:sqlite` (disponible depuis Node.js 22.5, sans dépendance externe). Si Node < 22.5, se replier sur `better-sqlite3`.
 - Pouvoir ajouter, supprimer des joueurs en cours de partie.
 - **[ DONE ]** Pouvoir choisir le nombre de joueurs au début d'une partie.

 ## Système de Jeu
 - **[ DONE ]** Configurer le nom des joueurs et créer des URL pour que les joueurs puissent se connecter. 
 - **[ DONE ]** Pouvoir choisir la classe que l'on veut jouer au début d'une partie.
 - Créer des fiches pour les personnages non-joueurs (PV, statistiques)
 - Créer différents états pour les situations possibles : Exploration (standard), Combat.
 - Mettre en place un système de degré de difficulté (DD) sur les tests demandés par le Maître du Jeu (MJ). 
 - Ajouter un système de combat :
    - Gérer les initiatives (Dé 20 + Sagesse) pour déterminer l'ordre des actions des joueurs et des personnages non-joueurs en combat.
    - Rendre les combats plus complexes avec des compétences.
 ## QoL
 - Afficher une petite animation quand le MJ est en train de réfléchir avec des termes et des référeneces à l'univers du jeu de rôle.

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
 - **[ DONE ]** ~~Créer des fiches pour les personnages non-joueurs (PV, statistiques)~~ Bestiaire SRD (`systems/dnd5e/data/monsters.json`), utilisé par la machine à états de combat (voir ci-dessous).
 - **[ DONE ]** ~~Créer différents états pour les situations possibles : Exploration (standard), Combat.~~ `gameState.combat.active` (système dnd5e uniquement — le système léger reste en mode libre, sans état de combat).
 - Mettre en place un système de degré de difficulté (DD) sur les tests demandés par le Maître du Jeu (MJ). 
 - **[ DONE ]** ~~Ajouter un système de combat~~ :
    - **[ DONE ]** ~~Gérer les initiatives (1d20 + Dextérité) pour déterminer l'ordre des actions des joueurs et des personnages non-joueurs en combat.~~ (corrigé — l'initiative 5E se base sur la Dextérité, pas la Sagesse comme indiqué précédemment ici.)
    - Rendre les combats plus complexes avec des compétences (sorts, actions spéciales autres que l'attaque de base) — non fait, un monstre n'utilise pour l'instant que sa première action listée dans le bestiaire.
    - **Point de vigilance (machine à états de combat, système D&D 5E) :** l'heuristique de ciblage des PNJ/monstres retenue au tour d'un monstre est volontairement simple pour l'instant (le MJ IA désigne narrativement une cible, avec un repli automatique sur "le joueur avec le moins de PV" si la désignation est absente/mal formée). Les combats risquent de ralentir si plusieurs monstres agissent dans le même round (un appel MJ IA par tour de monstre). Une piste d'amélioration future : une logique de ciblage plus riche que le simple "moins de PV" (comportement différencié par monstre, mémoire du dernier attaquant, etc.), à évaluer une fois la machine à états en place et testée en conditions réelles.
 
 ## Outils d'auteur
 - **Éditeur de campagne (interface web)** : pour l'instant, les campagnes D&D 5E (voir `docs/adr/0001-systemes-de-jeu-multiples.md`) sont écrites à la main sous forme de fichiers de code (`campaigns/<id>.js`), sur le même principe que `scenario.js` aujourd'hui — pas d'interface graphique dédiée. Une piste d'amélioration future serait une vraie interface web d'édition (formulaire admin pour créer/modifier une campagne : personnages préconstruits, PNJ, statblocks) sans avoir à toucher au code. C'est un chantier à part entière, distinct de l'intégration runtime (sélecteur de système, reprise de campagne, import de personnage), à envisager seulement si l'écriture à la main devient un frein réel.

 ## QoL
 - Afficher une petite animation quand le MJ est en train de réfléchir avec des termes et des référeneces à l'univers du jeu de rôle.
 
 ## Optimisations
 - **[ DONE ]** ~~Ajouter un résumé automatique de la scène actuelle lors du chargement d'une partie pour avoir le contexte plutôt que de demander. L'idée de copier les entrées saisies par les joueurs et le MJ afin d'éviter de devoir demander à l'IA et consommer une trop grosse quantité de tokens lors de sessions longues.~~ Implémenté dans `gm.js` via deux mécanismes complémentaires :
   - **Prompt caching Anthropic** : le dernier message envoyé au MJ à chaque tour porte un marqueur `cache_control`, ce qui permet de facturer ~10% du tarif normal pour tout le contexte (system + historique) déjà envoyé aux tours précédents, au lieu du plein tarif à chaque fois. Visible dans les logs serveur via les lignes `[CACHE] lecture=... ecriture=... plein_tarif=...`.
   - **Condensation automatique de l'historique** (`maybeCondenseHistory()`) : au-delà de 24 messages, les échanges les plus anciens sont résumés par un appel dédié à Claude et stockés dans `gameState.historySummary`, puis retirés de l'historique brut (qui redescend à 16 messages). Le résumé est réinjecté dans le system prompt du MJ pour conserver la cohérence narrative sur les parties longues.
 - **Garde `systemId` explicite sur `POST /action` (durcissement, pas un bug actuel).** Les champs structurés optionnels de cette route (`spellId`/`slotLevel`, déjà en prod depuis la phase 7, et ceux à venir avec l'arriéré sorts/capacités — `smiteSlotLevel`, `layOnHands`, `channelDivinity`, `bonusAction`, voir `docs/adr/systemes_jeu_multiples/11-` à `22-`) ne sont aujourd'hui protégés que "par construction" : un joueur du système léger n'a ni `classId` ni `resources`, donc toute validation échoue proprement (400) sans jamais corrompre son état — mais il n'y a pas de garde `if (gameState.systemId !== "dnd5e") return ...` explicite en tête de route, contrairement à `POST /rest` (phase 9) qui, elle, vérifie `systemId` en tout premier. À évaluer : ajouter cette garde explicite en tête de `POST /action` pour ces champs, par cohérence et en anticipation d'une éventuelle évolution du système léger qui viendrait un jour à poser des champs `classId`/`resources` similaires.

--- 

# BUGS
Lors d'une demande de 2 jets de dés par le MJ, les jets de dés ne sont pas reconnus ou interprétés.
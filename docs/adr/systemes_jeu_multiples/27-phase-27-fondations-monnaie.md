# Phase 27 — Fondations monnaie (pièces d'or/d'argent/de cuivre)

*Prérequis : lire `01-phase-1-fondation-donnees-regles.md` (catalogue d'objets normalisé, `systems/dnd5e/index.js#buildItemCatalog`) et `02-phase-2-personnages.md` (schéma de campagne, budget d'équipement de départ).*

**Contexte plus large :** première étape d'un chantier en trois parties (fondations monnaie → marchand PNJ → table de loot de combat), demandé pour remplacer le don d'objet purement narratif du MJ IA (`[OBJET:...]`) par une interface d'achat structurée côté client, et ajouter une distribution de butin après combat. Cette phase pose uniquement la monnaie ; le marchand et le loot de combat font l'objet de phases séparées, qui la consomment.

**Décision actée en session, à ne pas re-questionner à l'implémentation :** la monnaie n'est **pas** un compteur séparé sur le joueur (pas de colonne `gold` en base). Elle vit dans l'inventaire comme n'importe quel objet empilable — trois entrées `copper-piece`/`silver-piece`/`gold-piece`, hand-authored (le SRD importé par `scripts/import-srd.js` ne modélise aucune pièce de monnaie comme objet). Ce choix réutilise telle quelle toute la mécanique d'inventaire déjà existante (persistance via la colonne `inventory` de `campaign_characters`, diffusion via l'événement SSE `inventory_update` déjà en place) sans ajouter de nouveau canal de synchronisation.

## Conception détaillée

**Catalogue.** `systems/dnd5e/data/currency.json` (nouveau fichier écrit à la main, jamais touché par `scripts/import-srd.js`) : trois entrées `{ index, name, valueCp, weight }`. Fusionnées dans le catalogue normalisé par `systems/dnd5e/index.js#normalizeCurrencyItem()` (`category: "currency"`, `stackable: true`, `price: null`, `emoji: "🪙"`, `valueCp` conservé pour la conversion), à côté de `normalizeEquipmentItem`/`normalizeMagicItem` dans `buildItemCatalog()`. Enregistré dans `systems/dnd5e/data/index.js#CATEGORY_FILES` comme les autres catégories.

**Conversions et dénominations.** Nouveau module `systems/dnd5e/currency.js` :
- `COIN_DENOMINATIONS` (ordre décroissant `gold-piece > silver-piece > copper-piece`) et `coinValueCp(itemId)`.
- `normalizeCostToCp(cost)` — équivalent entier (pièces de cuivre) de `character-builder.js#normalizeCostToGp` (qui renvoie une valeur décimale en po, utilisée seulement pour comparer à un budget) ; une transaction a besoin d'un montant exact.
- `coinStacksForValueCp(totalCp)` — décompose un montant en piles de pièces par répartition gloutonne (max de po, puis pa, puis pc), sous forme d'entrées `{itemId, quantity}`.

**Portefeuille (`game-state.js`).** Deux fonctions à côté de `buildStartingInventory`/`nextInstanceId` :
- `walletValueCp(player)` — somme `quantity × valueCp` des trois itemId de monnaie présents dans `player.inventory`.
- `setWalletValueCp(player, newTotalCp)` — retire toutes les piles de monnaie existantes puis reconstruit depuis `coinStacksForValueCp()`. Plus simple et plus robuste qu'un ajustement pièce à pièce (pas de simulation de "faire l'appoint" entre piles discrètes) ; les `instanceId` de monnaie ne sont donc pas stables d'une transaction à l'autre, sans conséquence puisque les pièces ne sont ni équipées ni suivies individuellement.

**Refactor `grantItem`.** Déplacé de `gm.js` (privé, câblé en dur sur le catalogue léger `ITEMS`) vers `game-state.js` (exporté, système-agnostique — `catalogItem` vient du catalogue résolu par l'appelant). `gm.js` importe désormais `grantItem` depuis `./game-state` au lieu de le redéfinir. Effet de bord corrigé au passage : le handler de la balise `[OBJET:...]` (`gm.js#parseTags`) résolvait jusqu'ici l'objet **uniquement** contre le catalogue léger, quel que soit le système actif — silencieusement inopérant en partie dnd5e (ids d'objets différents entre les deux catalogues). Il résout maintenant `dnd5eSystem.getItems()` quand `gameState.systemId === "dnd5e"`.

**Pécule de départ.** Aux trois points de création de personnage dnd5e (`server.js`) — `POST /admin/campaigns/:id/characters/create`, `POST /admin/campaigns/:id/characters/import`, `POST /admin/campaigns` (pregens) — le budget de classe non dépensé (`systems/dnd5e/data/starting-gold.json`) est converti en pièces et ajouté à l'inventaire de départ :
- `equipmentCostCp(equipmentEntries)` (nouveau, `server.js`) — coût total en cp d'une liste d'équipement (accepte un tableau d'itemId ou d'objets `{itemId, quantity}`). Un objet hors `equipment.json` (magique, id inconnu) compte pour 0 cp — repli assumé, on ne bloque jamais la création sur ce calcul (contrairement à `character-builder.js#validateEquipmentBudget`, qui lève une vraie erreur pour le même cas).
- `startingCoinEquipment(classId, equipmentEntries, overrideGoldCp)` — `budget − coût`, converti en piles de pièces via `coinStacksForValueCp`. `overrideGoldCp` permet à un pregen/import écrit à la main de fixer un montant précis (`pregen.gold`/`character.gold`, en po) plutôt que le calcul automatique.

**Affichage (`public/`).** Nouvel onglet "Bourse" (`category: "currency"`) dans `TABS_BY_SYSTEM.dnd5e` (`game.js`) — objets en lecture seule, sans action de menu contextuel (pas d'équiper/donner/détruire pour la monnaie dans cette phase). Résumé compact (ex. "12 po 4 pa") affiché sur la carte du joueur **lui-même uniquement** (`#wallet-badge-${PLAYER_ID}`), calculé côté client à partir de `itemCatalog` (pour `valueCp`) et de l'inventaire local — jamais sur la carte des autres joueurs, dont le snapshot broadcast (`sanitizePlayersForBroadcast`, `server.js`) ne contient jamais l'inventaire. Mis à jour à chaque `snapshot`/`inventory_update`.

**Hors périmètre explicite de cette phase :** aucune interface d'achat (phase suivante, marchand PNJ), aucune distribution de butin de combat (phase suivante, table de loot), aucun transfert de monnaie joueur → joueur (le `/action-give` générique n'est pas branché sur la catégorie `currency`).

## Éléments d'action

1. [x] `systems/dnd5e/data/currency.json` + enregistrement dans `data/index.js#CATEGORY_FILES`.
2. [x] `systems/dnd5e/index.js` : `normalizeCurrencyItem()`, fusion dans `buildItemCatalog()`, export du module `currency`.
3. [x] `systems/dnd5e/currency.js` : `coinValueCp`, `normalizeCostToCp`, `coinStacksForValueCp`.
4. [x] `game-state.js` : `walletValueCp`/`setWalletValueCp`, relocalisation + généralisation de `grantItem` (+ export).
5. [x] `gm.js` : consommation de `grantItem` depuis `game-state.js`, résolution du catalogue `[OBJET:...]` selon `gameState.systemId`.
6. [x] `server.js` : `equipmentCostCp`/`startingCoinEquipment`, branchés aux trois routes de création de personnage.
7. [x] `public/game.js`/`style.css` : onglet "Bourse", badge de portefeuille sur la carte du joueur, mise à jour sur `snapshot`/`inventory_update`.
8. [ ] Vérification manuelle : créer un personnage via `character-creator.html` en laissant du budget d'équipement inutilisé, vérifier l'apparition des pièces dans l'inventaire (onglet "Bourse") et le badge sur la carte joueur ; vérifier qu'un pregen dont l'équipement épuise exactement le budget de classe (ex. `barbare-type` de `campaigns/_exemple.js`) ne reçoit aucune pièce.

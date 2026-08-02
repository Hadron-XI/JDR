# Phase 29 — Table de loot de combat

*Prérequis : lire `27-phase-27-fondations-monnaie.md` (portefeuille en pièces) et `28-phase-28-marchand.md` (contexte du chantier marchand) — cette phase réutilise `walletValueCp`/`setWalletValueCp`/`grantItem`, et `04-phase-4-combat.md` pour `endCombat()`.*

**Contexte plus large :** troisième et dernière étape du chantier marchand (fondations monnaie → marchand PNJ → **table de loot de combat**). Objectif : qu'un combat distribue autre chose que de l'XP, sans intervention du MJ IA (même philosophie que le reste du contrat dnd5e : "le serveur calcule, le MJ narre").

**Décision actée en session, à ne pas re-questionner à l'implémentation :** la table de loot réutilise le même vocabulaire que le marchand (or + objets, catalogue `dnd5eSystem.getItems()`) mais reste un mécanisme **distinct** — pas de génération de stock marchand à partir d'une table de loot dans cette phase (déjà écarté en phase 28). Une table est une liste d'issues **mutuellement exclusives, tirées une seule fois par monstre vaincu** (pas des chances indépendantes cumulables).

## Conception détaillée

**Données** (écrites à la main, comme `currency.json` — le SRD importé ne modélise aucun butin par monstre) :
- `systems/dnd5e/data/loot-tables.json` : `{ [tableId]: [{ itemId?, quantity?: [min,max], goldRange?: [minGp,maxGp], weight }, ...] }`. Une entrée sans `itemId` ni `goldRange` représente "rien" — un résultat de table comme un autre, pas un cas d'erreur.
- `systems/dnd5e/data/monster-loot.json` : `{ [monsterId]: tableId }`, mapping optionnel — un monstre absent ne drop rien de plus que l'XP habituelle. Trois tables d'exemple fournies (`goblin-loot`, `skeleton-loot`, `hobgoblin-loot`), couvrant les monstres déjà utilisés dans les campagnes de test (`test-combat-gobelins`, `test-combat-4classes`).
- Les deux enregistrées dans `systems/dnd5e/data/index.js#CATEGORY_FILES` (`lootTables`, `monsterLoot`).

**Moteur** (`systems/dnd5e/loot-engine.js`, exposé via `systems/dnd5e/index.js#lootEngine`) :
- `rollLootTable(tableId)` → `{ goldGp, items: [{itemId, quantity}] }` — un seul tirage pondéré (`pickWeighted`, poids par défaut 1) parmi les entrées de la table ; table inconnue/vide → résultat vide, jamais d'erreur.
- `lootTableIdForMonster(monsterId)` — lookup direct dans `monster-loot.json`.
- Résolution **entièrement côté serveur** (`Math.random()`), jamais par le MJ.

**Distribution** (`game-state.js#endCombat()`, juste après le partage d'XP existant) :
- Un tirage `rollLootTable()` par monstre vaincu porteur d'une table, agrégés en `totalGoldGp`/`lootedItems`.
- Or : réparti également entre survivants en pièces de cuivre (`Math.floor(totalGoldGp*100 / nbSurvivants)`, reste perdu à l'arrondi — même logique que le partage d'XP juste au-dessus), crédité via `setWalletValueCp` (phase 27).
- Objets : distribués en **alternance (round-robin)** sur l'ordre des survivants (pas de choix du joueur — cohérent avec `[OBJET:...]` qui octroie aussi sans confirmation), via `grantItem` (catalogue résolu par `dnd5eSystem.getItems()`, nouvelle dépendance de `game-state.js` vers `systems/dnd5e/index.js` — vérifié sans cycle, ce module ne dépend pas de `game-state.js`).
- Résumé stocké dans un nouveau champ transitoire `gameState.lastCombatLoot` (`{ totalGoldGp, perPlayerGoldCp, goldRecipients, items: [{itemId, quantity, playerId}] }` ou `null`) — même registre que `pendingShopOpen` (phase 28), consommé par `server.js`. Rien n'est distribué hors combat structuré dnd5e (`gameState.systemId !== "dnd5e"` ou pas de survivant).

**Diffusion** (`server.js#broadcastPendingCombatLoot()`, appelée aux deux mêmes points que `broadcastPendingShopOpen()` — juste après chaque `askGM()` dans `POST /action`/`POST /roll`) :
- Construit un texte narratif déterministe (`buildCombatLootNarration`, sur le modèle de `buildDeathSaveNarration` — résolution mécanique, pas de génération MJ, pour ne pas consommer de budget token sur un événement déjà entièrement établi), ex. *"💰 Butin de combat : 4 po (2 po chacun), Dague (pour Grondin)."*
- Diffuse un événement SSE `combat_loot` (`{text}`) à tout le groupe, plus un `inventory_update` ciblé à chaque joueur dont l'inventaire/la bourse a réellement changé (`goldRecipients` ∪ destinataires d'objets) — sans ça, la carte joueur d'un récipiendaire resterait affichée avec son ancienne bourse jusqu'au prochain événement sans rapport.

**Frontend.** Aucun nouveau panneau — `public/game.js` : `case "combat_loot": appendSystem(event.text)`, dans le fil de narration existant. Le badge de bourse et l'onglet "Bourse" se rafraîchissent via l'`inventory_update` déjà géré (phase 27).

**Hors périmètre explicite :** loot hors combat (fouille de conteneur/PNJ), stock de marchand généré depuis une table de loot, choix du joueur sur qui reçoit quel objet.

## Éléments d'action

1. [x] `systems/dnd5e/data/loot-tables.json` + `monster-loot.json`, enregistrés dans `data/index.js`.
2. [x] `systems/dnd5e/loot-engine.js` (`rollLootTable`, `lootTableIdForMonster`), exposé via `systems/dnd5e/index.js`.
3. [x] `game-state.js` : `lastCombatLoot` dans `freshState()`, distribution dans `endCombat()`, nouvelle dépendance vers `systems/dnd5e/index.js`.
4. [x] `server.js` : `formatCp`/`buildCombatLootNarration`/`broadcastPendingCombatLoot()`, appelée après `askGM()` dans `POST /action` et `POST /roll`.
5. [x] `public/game.js` : `case "combat_loot"` dans le dispatcher SSE.
6. [x] Vérification unitaire directe (`node -e`) : distribution d'or et d'objets sur un faux état de combat, RNG forcé (`Math.random` remplacé), résultats vérifiés arithmétiquement.
7. [ ] Vérification manuelle en jeu : combat contre des gobelins (`monster-loot.json` mappe `goblin`), vérifier le message "💰 Butin de combat..." après `[COMBAT FIN]`, la mise à jour de la bourse/de l'inventaire des joueurs concernés, et qu'un monstre sans table (ex. loup) ne génère aucun message.

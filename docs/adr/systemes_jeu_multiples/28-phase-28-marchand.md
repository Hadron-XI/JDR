# Phase 28 — Marchand PNJ (achat)

*Prérequis : lire `27-phase-27-fondations-monnaie.md` (portefeuille en pièces, `walletValueCp`/`setWalletValueCp`, `grantItem`) et `02-phase-2-personnages.md` (schéma de campagne, pregens/namedNpcs).*

**Contexte plus large :** deuxième étape du chantier marchand (fondations monnaie → **marchand PNJ** → table de loot de combat). Objectif : remplacer le don d'objet purement narratif du MJ IA par une interface d'achat structurée côté client, moins coûteuse en appels MJ.

**Décision actée en session, à ne pas re-questionner à l'implémentation :** le stock d'un marchand est **fixe, déclaré à l'avance** dans le fichier de campagne — pas de génération aléatoire (réservée à la table de loot, phase suivante). Le MJ IA ne fait que déclencher l'ouverture de la boutique via une balise ; prix, stock et monnaie sont entièrement résolus par le serveur, jamais par le MJ. V1 achat uniquement, pas de revente au marchand.

## Conception détaillée

**Schéma de campagne.** Nouveau champ `merchants` (`campaigns/*.js`, illustré dans `_exemple.js` à côté de `namedNpcs`) :
```js
merchants: [
  { id: "borgo", name: "Borgo le Forgeron",
    stock: [
      { itemId: "longsword", price: { quantity: 15, unit: "gp" }, quantity: 3 },
      { itemId: "torch", price: { quantity: 1, unit: "cp" }, quantity: null }, // null = illimité
    ] },
]
```
`price` reprend exactement la forme `{quantity, unit}` de `equipment.json#cost` (une seule unité cp/sp/gp à la fois, comme le SRD) — convertie en cp via `systems/dnd5e/currency.js#normalizeCostToCp` pour la validation d'achat.

**État runtime.** `gameState.merchants` (`{ [merchantId]: { name, stock: [{itemId, price, quantity}] } }`), peuplé par `game-state.js#loadCampaign()` à partir de `campaignFile.merchants`, avec les quantités restantes écrasées par l'état persisté (`db.getMerchantsState(campaignId)`) — un marchand/objet absent de l'état persisté garde sa quantité déclarée (jamais encore vendu). Nouvelle colonne `campaigns.merchants_state` (JSON `{ [merchantId]: { [itemId]: quantiteRestante } }`, seules les entrées à quantité finie sont suivies) + `db.js#getMerchantsState`/`setMerchantsState`.

**Déclenchement.** Nouvelle balise `[BOUTIQUE:id_marchand]`, documentée dans `systems/dnd5e/index.js#buildRulesPromptFragment` (nouvelle section "BOUTIQUE", listant dynamiquement les marchands de la campagne active via `gameState.merchants` — même principe que la liste de monstres autorisés pour `[COMBAT DEBUT:...]`). Parsée dans `gm.js#parseTags` (branche `systemId === "dnd5e"`) : pose un champ transitoire `gameState.pendingShopOpen = merchantId` (même registre que `lastSkillCheckRoll`/`freeAction`), id inconnu ignoré silencieusement. Retirée de l'affichage joueur par `stripTags()`.

**Diffusion.** `server.js#broadcastPendingShopOpen()` consomme `pendingShopOpen` juste après chaque appel à `askGM()` (`POST /action` et `POST /roll`, mêmes deux points que `lastSkillCheckRoll`) et diffuse `{ type: "shop_open", merchantId, name, stock }` à **tous** les joueurs connectés (partie coopérative, chacun achète avec sa propre bourse).

**Achat.** `POST /action-shop-buy { player, merchantId, itemId, quantity }` (à côté de `action-give`/`action-destroy`) :
- valide stock suffisant (`stockEntry.quantity`, si fini) et monnaie suffisante (`walletValueCp(player) ≥ prix_cp × quantity`),
- `setWalletValueCp` (déduction) + `grantItem` (ajout à l'inventaire, catalogue `dnd5eSystem.getItems()`),
- décrémente `stockEntry.quantity` en mémoire et persiste **immédiatement** dans `campaigns.merchants_state` (comme `checkLevelUp` persiste `pendingLevelUp`),
- persiste **aussi immédiatement** l'inventaire/la bourse de l'acheteur (`db.upsertCampaignCharacter`, même forme complète que `performAutosave`) — repéré en vérification manuelle : sans ça, un crash entre l'achat et le prochain autosave laissait le stock du marchand déjà décompté (persistant) alors que le paiement du joueur, lui, suivait encore le timer d'autosave habituel (comme `action-give`/`action-equip`) et pouvait donc être perdu — le marchand aurait "vendu dans le vide". Les deux écritures DB restent immédiates et synchrones dans la même requête,
- diffuse `inventory_update` (à l'acheteur) + `shop_update` (`{merchantId, stock}`, à tous, pour que les autres clients voient le stock à jour).

**Aucune notion d'état "boutique ouverte/fermée" côté serveur** — la route reste appelable tant que `gameState.merchants[merchantId]` existe, sans dépendre d'un flag posé par `[BOUTIQUE:...]`. Confiance assumée entre joueurs coopératifs, comme partout ailleurs sur la plateforme (ex. `/rest`, déclenchable par n'importe quel joueur).

**Frontend (`public/`).** Nouveau panneau `#shop-panel`, sur le même patron générique que `#sheet-panel` (classe `.history-panel`/`.history-content`/`.history-close` réutilisées telles quelles) — troisième panneau du côté droit, donc `openHistoryPanel()`/`openSheetPanel()`/`openShopPanel()` se ferment désormais mutuellement toutes les trois (auparavant paire history/sheet uniquement). Ouvert automatiquement pour tous à la réception de `shop_open` ; un bouton `#shop-toggle` dans le footer (masqué tant qu'aucune boutique n'a été rencontrée) permet de le rouvrir après fermeture, en réaffichant la dernière boutique connue (`lastShopData`, état client). Chaque ligne affiche emoji/nom/prix formaté (`formatCp`, réutilisé pour le badge de bourse de la phase 27)/quantité restante, bouton "Acheter" désactivé si stock épuisé ou bourse insuffisante (estimation client, revalidée intégralement côté serveur).

**Hors périmètre explicite de cette phase :** revente au marchand, génération de stock aléatoire, état "boutique ouverte" côté serveur, notification de rupture de stock en temps réel au MJ.

## Éléments d'action

1. [x] `db.js` : colonne `campaigns.merchants_state` + `getMerchantsState`/`setMerchantsState`.
2. [x] `game-state.js` : `gameState.merchants`/`pendingShopOpen` dans `freshState()`, chargement dans `loadCampaign()`.
3. [x] `systems/dnd5e/index.js` : section "BOUTIQUE" dans `buildRulesPromptFragment`, listant les marchands de `gameState.merchants`.
4. [x] `gm.js` : parsing de `[BOUTIQUE:id_marchand]` dans `parseTags()`, retrait dans `stripTags()`.
5. [x] `server.js` : `broadcastPendingShopOpen()` (appelé après `askGM()` dans `POST /action` et `POST /roll`), route `POST /action-shop-buy`.
6. [x] `campaigns/_exemple.js` : exemple `merchants` (commenté, comme `namedNpcs`).
7. [x] `public/index.html`/`game.js`/`style.css` : panneau `#shop-panel`, bouton `#shop-toggle`, gestion des événements `shop_open`/`shop_update`, achat via `POST /action-shop-buy`.
8. [ ] Vérification manuelle : déclarer un marchand de test avec un objet à stock fini et un à stock illimité, déclencher `[BOUTIQUE:...]` (ou appeler directement `POST /action-shop-buy`), acheter jusqu'à épuisement du stock fini, vérifier le bouton désactivé (stock épuisé, puis monnaie insuffisante), vérifier la persistance du stock entamé après redémarrage du serveur (`npm start` puis reprise de la campagne).

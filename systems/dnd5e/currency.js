// Conversions et dénominations de monnaie D&D 5E (pièces de cuivre/argent/or)
// — voir data/currency.json (écrit à la main, le SRD importé ne modélise pas
// la monnaie comme un objet d'inventaire) et game-state.js#walletValueCp/
// setWalletValueCp pour la lecture/écriture du portefeuille d'un joueur
// (la monnaie vit dans l'inventaire comme un objet empilable ordinaire,
// jamais un compteur séparé — voir docs/adr/systemes_jeu_multiples/).

const data = require("./data");

// Ordre décroissant — utilisé pour une répartition gloutonne (max de po,
// puis pa, puis pc) par coinStacksForValueCp ci-dessous.
const COIN_DENOMINATIONS = ["gold-piece", "silver-piece", "copper-piece"];

function coinValueCp(itemId) {
  return data.get("currency")[itemId]?.valueCp || 0;
}

// Convertit un coût SRD `{ quantity, unit }` (equipment.json, ou un prix de
// marchand écrit à la main sur le même modèle) en entier de pièces de cuivre
// exact. Contrairement à character-builder.js#normalizeCostToGp (qui
// renvoie une valeur décimale en po, utilisée seulement pour comparer à un
// budget), une transaction (achat, butin) a besoin d'un montant entier exact.
function normalizeCostToCp(cost) {
  const perCp = { cp: 1, sp: 10, gp: 100 };
  return Math.round(cost.quantity * (perCp[cost.unit] ?? 0));
}

// Décompose un montant en cp en piles de pièces (répartition gloutonne : max
// de po, puis pa, puis pc), sous la forme d'entrées directement injectables
// dans un inventaire (instanceId à ajouter par l'appelant). Omet les
// dénominations à 0 plutôt que de pousser des piles vides.
function coinStacksForValueCp(totalCp) {
  let remaining = Math.max(0, Math.round(totalCp));
  const stacks = [];
  for (const itemId of COIN_DENOMINATIONS) {
    const value = coinValueCp(itemId);
    const quantity = Math.floor(remaining / value);
    remaining -= quantity * value;
    if (quantity > 0) stacks.push({ itemId, quantity });
  }
  return stacks;
}

module.exports = { COIN_DENOMINATIONS, coinValueCp, normalizeCostToCp, coinStacksForValueCp };

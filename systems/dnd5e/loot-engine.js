// Table de loot de combat (chantier marchand, phase 29 — voir
// docs/adr/systemes_jeu_multiples/29-phase-29-loot-combat.md). Résolution
// pondérée côté serveur, jamais par le MJ IA (même philosophie que
// rules-engine.js : "le serveur calcule, le MJ narre").
//
// Schéma de systems/dnd5e/data/loot-tables.json (écrit à la main, comme
// currency.json — le SRD ne modélise aucun butin par monstre) :
//   { [tableId]: [{ itemId?, quantity?: [min, max], goldRange?: [minGp, maxGp], weight }, ...] }
// Chaque table est une liste d'issues MUTUELLEMENT EXCLUSIVES, tirées au sort
// une seule fois par monstre vaincu (pondérées par `weight`, défaut 1) — pas
// une liste de chances indépendantes. Une entrée SANS itemId ni goldRange
// représente "rien" (le monstre ne portait rien d'utile), un résultat de
// table comme un autre. `quantity` par défaut à [1, 1] si `itemId` est
// présent sans borne explicite.
//
// systems/dnd5e/data/monster-loot.json fait le lien monsterId -> tableId,
// écrit à la main lui aussi et optionnel : un monstre absent de ce fichier ne
// droppe rien de plus que l'XP habituelle (voir game-state.js#endCombat).

const data = require("./data");

function pickWeighted(entries) {
  const total = entries.reduce((sum, e) => sum + (e.weight || 1), 0);
  let roll = Math.random() * total;
  for (const entry of entries) {
    roll -= entry.weight || 1;
    if (roll <= 0) return entry;
  }
  return entries[entries.length - 1];
}

function rollRangeInt([min, max]) {
  return min + Math.floor(Math.random() * (max - min + 1));
}

// Résout le butin d'UN monstre vaincu portant la table `tableId` — un seul
// tirage pondéré parmi les entrées de la table. Renvoie toujours la même
// forme, y compris quand la table est inconnue/vide ou que le tirage retombe
// sur une entrée "rien" (goldGp: 0, items: []).
function rollLootTable(tableId) {
  const table = data.get("lootTables")[tableId];
  if (!table || table.length === 0) return { goldGp: 0, items: [] };

  const entry = pickWeighted(table);
  const result = { goldGp: 0, items: [] };
  if (entry.goldRange) {
    result.goldGp = rollRangeInt(entry.goldRange);
  }
  if (entry.itemId) {
    result.items.push({ itemId: entry.itemId, quantity: rollRangeInt(entry.quantity || [1, 1]) });
  }
  return result;
}

// Table de loot déclarée pour un monstre donné, ou null si ce monstre ne
// porte rien de spécifique (voir monster-loot.json).
function lootTableIdForMonster(monsterId) {
  return data.get("monsterLoot")[monsterId] || null;
}

module.exports = { rollLootTable, lootTableIdForMonster };

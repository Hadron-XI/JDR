// Point d'accès aux données SRD importées (voir scripts/import-srd.js).
//
// Chaque catégorie est dans son propre fichier JSON sous ce dossier et n'est chargée
// en mémoire qu'au premier appel de get() pour cette catégorie (require() met lui-même
// en cache le résultat pour les appels suivants). Ça évite de parser ~3 Mo de JSON
// (sorts + monstres + objets magiques cumulés) au démarrage du serveur alors qu'une
// partie donnée n'a besoin, par exemple, que des classes et des sorts.
//
// "levels" fait exception : plutôt qu'un seul gros fichier, chaque classe a le sien
// sous data/levels/ (levels-<classe>.json), pour rester lisible et gérable avec la
// future intégration des sous-classes. get("levels") fusionne ces fichiers en un
// seul objet indexé par "<classe>-<niveau>", même contrat qu'avant pour les appelants
// (voir rules-engine.js).

const fs = require("fs");
const path = require("path");

const CATEGORY_FILES = {
  abilityScores: "./ability-scores.json",
  skills: "./skills.json",
  damageTypes: "./damage-types.json",
  conditions: "./conditions.json",
  classes: "./classes.json",
  // Contrairement aux autres catégories, pas un import SRD (l'API 5e-bits ne
  // couvre pas les backgrounds) — écrit à la main, sur le modèle
  // d'invocations.json (voir docs/adr/creations-et-niveaux/02-*.md).
  backgrounds: "./backgrounds.json",
  spells: "./spells.json",
  monsters: "./monsters.json",
  equipment: "./equipment.json",
  magicItems: "./magic-items.json",
  // Contrairement aux autres catégories, pas un import SRD (5e-bits ne couvre
  // pas les pièces de monnaie comme objets d'inventaire) — écrit à la main,
  // voir systems/dnd5e/index.js#normalizeCurrencyItem.
  currency: "./currency.json",
  feats: "./feats.json",
  // Contrairement aux autres catégories, pas un import SRD (5e-bits ne couvre
  // pas les Invocations occultes) — écrit à la main, sur le modèle de
  // feats.json (phase 19, voir docs/adr/systemes_jeu_multiples/19-*.md).
  invocations: "./invocations.json",
  // Descriptions textuelles des features de classe/sous-classe (phase 26,
  // voir docs/adr/systemes_jeu_multiples/26-*.md) — data/levels dit QUAND une
  // feature se débloque, ce fichier dit CE QU'ELLE FAIT (texte SRD brut).
  features: "./features.json",
  // Table de loot de combat (chantier marchand, phase 29) — pas un import SRD
  // (le SRD ne modélise pas de butin par monstre), écrites à la main. Schéma
  // documenté dans systems/dnd5e/loot-engine.js.
  lootTables: "./loot-tables.json",
  monsterLoot: "./monster-loot.json",
};

const LEVELS_DIR = path.join(__dirname, "levels");

let levelsCache = null;

function loadLevels() {
  if (!levelsCache) {
    levelsCache = {};
    for (const fileName of fs.readdirSync(LEVELS_DIR)) {
      Object.assign(levelsCache, require(path.join(LEVELS_DIR, fileName)));
    }
  }
  return levelsCache;
}

/**
 * Renvoie le catalogue normalisé (objet indexé par id) d'une catégorie SRD donnée.
 * Lève une erreur explicite si la catégorie n'existe pas plutôt que de renvoyer
 * `undefined` silencieusement — utile pour repérer vite une faute de frappe d'id.
 */
function get(category) {
  if (category === "levels") {
    return loadLevels();
  }
  const filePath = CATEGORY_FILES[category];
  if (!filePath) {
    throw new Error(`Catégorie SRD inconnue : "${category}" (attendu : levels, ${Object.keys(CATEGORY_FILES).join(", ")})`);
  }
  return require(filePath);
}

module.exports = { get };

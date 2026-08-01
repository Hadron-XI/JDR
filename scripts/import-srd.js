// Import ponctuel des données SRD 5E depuis le dataset ouvert 5e-bits/5e-database
// (code MIT, contenu SRD sous licence OGL 1.0a — voir docs/adr/0001-systemes-de-jeu-multiples.md).
//
// Ce script ne tourne jamais en jeu : on l'exécute à la main (`npm run import:srd`)
// quand on veut regénérer systems/dnd5e/data/, par exemple après une mise à jour du
// dataset source. Un fichier JSON par catégorie est écrit (plutôt qu'un seul fichier
// monolithique) pour deux raisons : éviter de charger en mémoire des catégories non
// utilisées (voir data/index.js, chargement paresseux), et garder les fichiers
// inspectables/éditables indépendamment les uns des autres pendant le développement.

const fs = require("fs");
const path = require("path");

const SOURCE_BASE = "https://raw.githubusercontent.com/5e-bits/5e-database/main/src/2014/en";
const OUTPUT_DIR = path.join(__dirname, "..", "systems", "dnd5e", "data");

// Catégories retenues pour la phase 1 (fondation données/règles) — voir l'annexe
// "Conception détaillée de la phase 1" de l'ADR-0001 pour la justification du périmètre.
// Clé = nom de catégorie interne (utilisé par data/index.js), valeur = nom du fichier source.
const CATEGORIES = {
  abilityScores: "5e-SRD-Ability-Scores.json",
  skills: "5e-SRD-Skills.json",
  damageTypes: "5e-SRD-Damage-Types.json",
  conditions: "5e-SRD-Conditions.json",
  classes: "5e-SRD-Classes.json",
  levels: "5e-SRD-Levels.json",
  spells: "5e-SRD-Spells.json",
  monsters: "5e-SRD-Monsters.json",
  equipment: "5e-SRD-Equipment.json",
  magicItems: "5e-SRD-Magic-Items.json",
  features: "5e-SRD-Features.json",
};

/**
 * Convertit une clé snake_case (format de la source) en camelCase (convention du projet).
 * Ex: "hit_die" → "hitDie", "damage_at_slot_level" → "damageAtSlotLevel".
 */
function toCamelCase(key) {
  return key.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
}

/**
 * Convertit un nom de catégorie camelCase en nom de fichier kebab-case.
 * Ex: "abilityScores" → "ability-scores.json", "magicItems" → "magic-items.json".
 */
function toKebabFileName(categoryKey) {
  return categoryKey.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase() + ".json";
}

/**
 * Nettoie récursivement une valeur issue de la source :
 * - renomme les clés en camelCase pour rester cohérent avec le reste du code (scenario.js) ;
 * - supprime les clés "url" (liens internes à l'API source, inutiles une fois les données
 *   rapatriées localement — nos propres id de catalogue les remplacent).
 * Les tableaux sont traités élément par élément, les primitives renvoyées telles quelles.
 */
function cleanValue(value) {
  if (Array.isArray(value)) {
    return value.map(cleanValue);
  }
  if (value && typeof value === "object") {
    const result = {};
    for (const [key, val] of Object.entries(value)) {
      if (key === "url") continue;
      result[toCamelCase(key)] = cleanValue(val);
    }
    return result;
  }
  return value;
}

/**
 * Transforme un tableau brut de la source (liste d'entrées avec un champ "index")
 * en objet indexé par cet identifiant stable — même forme que CLASSES/ITEMS dans
 * scenario.js, pour que systems/dnd5e/ s'utilise de façon symétrique à systems/leger/.
 */
function indexByKey(rawArray) {
  const result = {};
  for (const rawEntry of rawArray) {
    const entry = cleanValue(rawEntry);
    result[rawEntry.index] = entry;
  }
  return result;
}

/**
 * Écrit la catégorie "levels" dans systems/dnd5e/data/levels/, un fichier par classe
 * (levels-<classe>.json) plutôt qu'un unique levels.json — voir data/index.js pour
 * la logique de fusion à la lecture.
 */
function writeLevelsByClass(normalized) {
  const byClass = {};
  for (const [levelKey, entry] of Object.entries(normalized)) {
    const classIndex = entry.class.index;
    if (!byClass[classIndex]) byClass[classIndex] = {};
    byClass[classIndex][levelKey] = entry;
  }

  const levelsDir = path.join(OUTPUT_DIR, "levels");
  fs.mkdirSync(levelsDir, { recursive: true });
  for (const [classIndex, entries] of Object.entries(byClass)) {
    const outputFile = path.join(levelsDir, `levels-${classIndex}.json`);
    fs.writeFileSync(outputFile, JSON.stringify(entries, null, 2));
    console.log(`[IMPORT-SRD]   → ${Object.keys(entries).length} entrées écrites dans ${path.relative(process.cwd(), outputFile)}`);
  }
}

/**
 * Télécharge un fichier JSON de catégorie depuis le dataset source.
 * Lève une erreur explicite si le fichier n'existe pas ou si le réseau échoue,
 * plutôt que de laisser un import partiel silencieux se glisser dans data/.
 */
async function fetchCategory(fileName) {
  const url = `${SOURCE_BASE}/${fileName}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Échec du téléchargement de ${fileName} (${response.status} ${response.statusText})`);
  }
  return response.json();
}

// --- Feats (SRD 5.2.1 / 2024, licence CC-BY-4.0 — distincte de l'OGL 1.0a
// des catégories ci-dessus) : toujours republiées par 5e-bits/5e-database,
// mais sous une arborescence différente car les feats n'existent pas dans la
// SRD 5.1. Traitées à part plutôt qu'ajoutées à CATEGORIES : base d'URL
// différente, filtrage d'une entrée, et un champ effect injecté (absent de
// la source) — trois écarts qui ne valent pas la peine de généraliser le
// pipeline générique ci-dessus pour un seul cas.
const FEATS_SOURCE_BASE = "https://raw.githubusercontent.com/5e-bits/5e-database/main/src/2024/en";

// ATTENTION avant de relancer ce script : `feats.json` contient aujourd'hui
// deux entrées AJOUTÉES À LA MAIN, absentes du dataset 5e-bits SRD 5.2.1
// téléchargé ci-dessous — "dueling" et "protection" (styles de combat SRD 5.1
// / OGL 1.0a 2014, docs/adr/classes/fighter.md chantier 5), nécessaires pour
// que Combat en duel/Protection soient sélectionnables en jeu (la validation
// de POST /level-up exige une entrée dans ce catalogue). Une ré-exécution de
// ce script ÉCRASE `feats.json` en entier et fait donc disparaître ces deux
// entrées sans avertissement — à réinjecter manuellement après tout import,
// tant qu'elles ne rejoignent pas le dataset source.
async function importFeats() {
  console.log("[IMPORT-SRD] Téléchargement de 5e-SRD-Feats.json (SRD 5.2.1, CC-BY-4.0, Wizards of the Coast)...");
  const response = await fetch(`${FEATS_SOURCE_BASE}/5e-SRD-Feats.json`);
  if (!response.ok) {
    throw new Error(`Échec du téléchargement de 5e-SRD-Feats.json (${response.status} ${response.statusText})`);
  }
  const raw = await response.json();
  const feats = {};
  for (const rawEntry of raw) {
    // Déjà modélisé en dur par asiChoice.type === "ability" (phase 10) —
    // l'importer ferait doublon.
    if (rawEntry.index === "ability-score-improvement") continue;
    const entry = cleanValue(rawEntry);
    delete entry.type; // "origin"/"general"/"epic-boon" — non modélisé cette phase
    entry.effect = null; // réservé à un usage futur homebrew (abilityBonus, maxHpPerLevel)
    feats[rawEntry.index] = entry;
  }
  const outputFile = path.join(OUTPUT_DIR, "feats.json");
  fs.writeFileSync(outputFile, JSON.stringify(feats, null, 2));
  console.log(`[IMPORT-SRD]   → ${Object.keys(feats).length} entrées écrites dans ${path.relative(process.cwd(), outputFile)}`);
  return Object.keys(feats).length;
}

/**
 * Point d'entrée : télécharge chaque catégorie retenue, la normalise, et l'écrit
 * dans son propre fichier sous systems/dnd5e/data/. Écrit aussi meta.json avec la
 * date d'import et la source, pour tracer d'où viennent les données en cas de doute.
 */
async function main() {
  console.log("[IMPORT-SRD] Démarrage de l'import depuis", SOURCE_BASE);
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  for (const [key, fileName] of Object.entries(CATEGORIES)) {
    console.log(`[IMPORT-SRD] Téléchargement de ${fileName}...`);
    const raw = await fetchCategory(fileName);
    const normalized = indexByKey(raw);

    if (key === "levels") {
      writeLevelsByClass(normalized);
      continue;
    }

    const outputFile = path.join(OUTPUT_DIR, toKebabFileName(key));
    fs.writeFileSync(outputFile, JSON.stringify(normalized, null, 2));
    console.log(`[IMPORT-SRD]   → ${Object.keys(normalized).length} entrées écrites dans ${path.relative(process.cwd(), outputFile)}`);
  }

  const featsCount = await importFeats();

  const meta = {
    source: "5e-bits/5e-database (SRD 5.1, OGL 1.0a)",
    importedAt: new Date().toISOString(),
    categories: Object.keys(CATEGORIES),
    feats: { source: "5e-bits/5e-database (SRD 5.2.1, CC-BY-4.0) — Wizards of the Coast", count: featsCount },
  };
  fs.writeFileSync(path.join(OUTPUT_DIR, "meta.json"), JSON.stringify(meta, null, 2));

  console.log(`[IMPORT-SRD] Terminé — ${Object.keys(CATEGORIES).length} catégories + feats écrites dans ${path.relative(process.cwd(), OUTPUT_DIR)}`);
}

main().catch((err) => {
  console.error("[IMPORT-SRD] Échec de l'import :", err.message);
  process.exit(1);
});

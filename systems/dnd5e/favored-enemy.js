// Ennemi juré (Favored Enemy, Rôdeur, docs/adr/classes/ranger.md) — module
// pur, écrit à la main (comme expertise.js) : liste des 14 types de créature
// du SRD sélectionnables (le bestiaire importé ne détaille pas les races
// d'humanoïdes, "humanoid" reste un type parmi les autres sans granularité
// de race — simplification assumée, voir le document source) et les paliers
// de choix (1 à la création, +1 aux niveaux 6 et 14).
const FAVORED_ENEMY_TYPES = [
  "aberration",
  "beast",
  "celestial",
  "construct",
  "dragon",
  "elemental",
  "fey",
  "fiend",
  "giant",
  "humanoid",
  "monstrosity",
  "ooze",
  "plant",
  "undead",
];

// Niveaux de montée de niveau qui accordent un ennemi juré supplémentaire
// (le niveau 1 est un choix de création, pas un level-up — voir server.js
// POST /admin/campaigns/:id/characters/create, distinct de POST /level-up).
const FAVORED_ENEMY_LEVEL_UP_LEVELS = [6, 14];

function favoredEnemySlotsGrantedAtLevel(classId, level) {
  return classId === "ranger" && FAVORED_ENEMY_LEVEL_UP_LEVELS.includes(level) ? 1 : 0;
}

module.exports = { FAVORED_ENEMY_TYPES, FAVORED_ENEMY_LEVEL_UP_LEVELS, favoredEnemySlotsGrantedAtLevel };

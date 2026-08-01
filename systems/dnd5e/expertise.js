// Expertise — brique partagée Voleur + Barde (docs/adr/classes/rogue.md,
// chantier "Expertise"). Double le bonus de maîtrise sur des compétences déjà
// maîtrisées, à des niveaux fixes par classe. Voleur : niveau 1 (à la
// création) et niveau 6 ; Barde : niveaux 3 et 10 (docs/adr/classes/bard.md
// chantier C se contente de brancher cette table, l'infrastructure vit ici).
// Même esprit que resources.js/bonus-actions.js : table écrite à la main,
// module pur sans référence à gameState.
const EXPERTISE_LEVELS = {
  rogue: { 1: 2, 6: 2 },
  bard: { 3: 2, 10: 2 },
};

function expertiseSlotsGrantedAtLevel(classId, level) {
  return EXPERTISE_LEVELS[classId]?.[level] || 0;
}

module.exports = { EXPERTISE_LEVELS, expertiseSlotsGrantedAtLevel };

// Registre des activités d'action bonus (phase 21 — fondation générique).
// Même principe que condition-effects.js (phase 16) : écrit à la main, pas
// importé. Une seule entrée livrée dans cette phase (hide, Action rusée du
// Voleur) ; conçu pour en recevoir d'autres (sorts à action bonus, objets
// consommables...) sans reprendre la plomberie côté server.js#POST /action
// — voir docs/adr/systemes_jeu_multiples/21-phase-21-action-rusee-voleur.md,
// section "Hors périmètre" pour ce qui est explicitement reporté.
//
// La résolution mécanique de chaque entrée (jets de dés, effets posés) vit
// dans gm.js, pas ici — ce fichier ne fait que déclarer les prérequis d'accès,
// cohérent avec la séparation déjà en place (resources.js/condition-effects.js
// restent des modules purs, sans référence à gameState).
const BONUS_ACTION_DEFINITIONS = {
  hide: {
    label: "Se cacher",
    // Action rusée (Cunning Action) débloquée au niveau 2 chez le Voleur.
    requires: (player) => player.classId === "rogue" && player.level >= 2,
  },
};

function bonusActionDefinition(id) {
  return BONUS_ACTION_DEFINITIONS[id] || null;
}

module.exports = { BONUS_ACTION_DEFINITIONS, bonusActionDefinition };

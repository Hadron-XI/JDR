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
  // Rage (Barbare, phase 24) : le prérequis de classe seul ici — la
  // vérification de la ressource (resources.rage.current > 0) vit dans
  // server.js#POST /action, comme les autres ressources structurées.
  rage: {
    label: "Rage",
    requires: (player) => player.classId === "barbarian",
  },
  // Inspiration bardique (Barde, phase 24) : porte un paramètre de ciblage
  // (bonusAction.targetId), validé dans server.js#POST /action, pas ici —
  // limitée RAW au prochain jet d'attaque de la cible uniquement (pas de jet
  // de compétence/sauvegarde), même écart assumé que Se cacher.
  "bardic-inspiration": {
    label: "Inspiration bardique",
    requires: (player) => player.classId === "bard",
  },
};

function bonusActionDefinition(id) {
  return BONUS_ACTION_DEFINITIONS[id] || null;
}

// Un sort dont le temps d'incantation est "1 action bonus" (Soin en mot,
// Faveur divine, Pas voilé...) se dispute RAW le même emplacement de tour
// que les activités déclarées ci-dessus (Se cacher...) — voir
// docs/adr/systemes_jeu_multiples/23-phase-23-sorts-action-bonus.md.
// Fonction pure (pas de gameState), réutilisée en validation et en
// résolution dans server.js#POST /action.
function isBonusActionSpell(spell) {
  return spell?.castingTime === "1 bonus action";
}

module.exports = { BONUS_ACTION_DEFINITIONS, bonusActionDefinition, isBonusActionSpell };

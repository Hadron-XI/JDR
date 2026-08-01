// Fondation sous-classes (phase 26) — fonctions pures, aucun état de partie,
// même esprit que resources.js/bonus-actions.js/condition-effects.js. Voir
// docs/adr/systemes_jeu_multiples/26-phase-26-fondation-sous-classes.md.

const data = require("./data");

/**
 * Features de sous-classe débloquées jusqu'à `level` inclus, avec leur
 * description SRD brute — croise data/levels (quel niveau débloque quelle
 * feature) et data/features (le texte de chaque feature).
 */
function subclassFeaturesUpToLevel(classId, subclassId, level) {
  const classInfo = data.get("classes")[classId];
  if (!classInfo?.subclasses?.some((s) => s.index === subclassId)) {
    throw new Error(`Sous-classe inconnue pour ${classId} : ${subclassId}`);
  }

  const levels = data.get("levels");
  const featuresCatalog = data.get("features");
  const unlocked = [];
  for (let n = 1; n <= level; n++) {
    const entry = levels[`${subclassId}-${n}`];
    if (!entry) continue;
    for (const { index, name } of entry.features) {
      unlocked.push({ index, name, level: n, desc: featuresCatalog[index]?.desc || [] });
    }
  }
  return unlocked;
}

// Registre de suivi (pas consulté par le moteur, chaque câblage vit dans son
// propre module) des features de sous-classe passées de "texte seul injecté
// au MJ IA" à effectivement câblées mécaniquement — un featureId y est ajouté
// à mesure du câblage. Première entrée (docs/adr/classes/fighter.md) : seuil
// de critique variable du Champion, voir gm.js#resolvePlayerAttack
// (criticalThreshold) et rules-engine.js#resolveAttackRoll.
const SUBCLASS_MECHANICS = {
  champion: ["improved-critical", "superior-critical"],
};

module.exports = { subclassFeaturesUpToLevel, SUBCLASS_MECHANICS };

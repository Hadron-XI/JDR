// Forme sauvage (Wild Shape, Druide) — docs/adr/classes/druid.md, volet 2.
// Catalogue des formes disponibles généré dynamiquement depuis data/monsters.json
// (jamais une liste figée à la main) — cohérent avec le reste du projet
// (subclassFeaturesUpToLevel, spellSlotDefinitionsForClass...) et robuste à
// une future régénération du dataset SRD. Fonctions pures, aucun état de
// partie ici.

const data = require("./data");
const resources = require("./resources");

/** Bêtes du bestiaire SRD accessibles en Forme sauvage à ce niveau de Druide
 * (CR/nage/vol selon classSpecific.wildShapeMaxCr/wildShapeSwim/wildShapeFly). */
function availableWildShapeForms(druidLevel) {
  const { wildShapeMaxCr, wildShapeSwim, wildShapeFly } =
    resources.levelEntry("druid", druidLevel).classSpecific;
  return Object.values(data.get("monsters")).filter((m) => {
    if (m.type !== "beast") return false;
    if (m.challengeRating > wildShapeMaxCr) return false;
    if (!wildShapeFly && m.speed?.fly) return false;
    if (!wildShapeSwim && m.speed?.swim) return false;
    return true;
  });
}

function isValidWildShapeForm(monsterId, druidLevel) {
  return availableWildShapeForms(druidLevel).some((m) => m.index === monsterId);
}

module.exports = { availableWildShapeForms, isValidWildShapeForm };

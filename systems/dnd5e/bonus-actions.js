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
const data = require("./data");

// Pures (pas de gameState) — utilisées par le prérequis "offhand-attack"
// ci-dessous, même principe que hasShieldEquipped (reactions.js).
function equippedWeapons(player) {
  const equipment = data.get("equipment");
  return (player.inventory || [])
    .filter((inst) => inst.equipped)
    .map((inst) => equipment[inst.itemId])
    .filter((item) => item?.equipmentCategory?.index === "weapon");
}
function isLightWeapon(item) {
  return !!item?.properties?.some((p) => p.index === "light");
}

const BONUS_ACTION_DEFINITIONS = {
  hide: {
    label: "Se cacher",
    // Action rusée (Cunning Action) débloquée au niveau 2 chez le Voleur.
    // Vanish (Rôdeur niveau 14, docs/adr/classes/ranger.md) accorde le même
    // bénéfice ("Se cacher en action bonus") — extension triviale du même
    // prérequis, pas une entrée séparée.
    requires: (player) =>
      (player.classId === "rogue" && player.level >= 2) || (player.classId === "ranger" && player.level >= 14),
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
  // Forme sauvage — reprise de forme humaine (Druide, docs/adr/classes/
  // druid.md volet 5) : à volonté, gratuite (aucune ressource décomptée),
  // contrairement à l'activation qui consomme l'action principale (voir
  // server.js#POST /action, champ wildShapeActivate).
  "wild-shape-revert": {
    label: "Reprendre forme humaine",
    requires: (player) => !!player.wildShapeForm,
  },
  // Second Wind (Guerrier, docs/adr/classes/fighter.md chantier 1) — la
  // vérification de la ressource (resources.secondWind.current > 0) vit dans
  // server.js#POST /action, même principe que Rage ci-dessus.
  "second-wind": {
    label: "Second souffle",
    requires: (player) => player.classId === "fighter",
  },
  // Attaque à l'arme secondaire (Two-Weapon Fighting, RAW disponible à TOUTE
  // classe maniant deux armes légères, pas seulement le Guerrier — le style
  // "Combat à deux armes" lui-même, câblé dans gm.js, ajoute seulement le
  // modificateur de caractéristique aux dégâts de cette attaque). Vérifie ici
  // les deux armes légères (contrairement à Rage/Inspiration bardique
  // ci-dessus, où seule la ressource est vérifiée côté server.js) : ce
  // prérequis dépend de l'équipement, pas d'une ressource à charges.
  "offhand-attack": {
    label: "Attaque à l'arme secondaire",
    requires: (player) => {
      const weapons = equippedWeapons(player);
      return weapons.length >= 2 && isLightWeapon(weapons[0]) && isLightWeapon(weapons[1]);
    },
  },
  // Arts martiaux — frappe bonus gratuite (Moine, docs/adr/classes/monk.md
  // point 1, bénéfice 3) : aucune ressource décomptée, contrairement à
  // Rafale de coups ci-dessous — le garde-fou "un seul emplacement d'action
  // bonus par tour" (bonusActionUsedThisTurn) empêche déjà mécaniquement de
  // cumuler les deux le même tour (RAW, l'un ou l'autre jamais les deux).
  "martial-arts-strike": {
    label: "Frappe à mains nues (Arts martiaux)",
    requires: (player) => player.classId === "monk",
  },
  // Rafale de coups / Défense patiente / Pas du vent (docs/adr/classes/
  // monk.md chantier 2) — 1 Ki chacune, décompte vérifié côté server.js
  // (même principe que Rage/Frappe étourdissante), pas ici.
  "flurry-of-blows": {
    label: "Rafale de coups",
    requires: (player) => player.classId === "monk",
  },
  "patient-defense": {
    label: "Défense patiente",
    requires: (player) => player.classId === "monk",
  },
  "step-of-the-wind": {
    label: "Pas du vent",
    requires: (player) => player.classId === "monk",
  },
  // Flexible Casting (Ensorceleur, docs/adr/classes/sorcerer.md chantier 1) —
  // les deux sens (points→emplacement et emplacement→points) sont RAW une
  // action bonus, migrés depuis les anciennes routes /create-spell-slot
  // (calquée à tort sur /rest, hors combat uniquement) vers ce registre pour
  // rester cohérentes avec Rage/Inspiration bardique/etc. Coût/crédit exact
  // vérifié côté server.js#POST /action (bonusAction.slotLevel), pas ici.
  "create-spell-slot": {
    label: "Créer un emplacement de sort",
    requires: (player) => player.classId === "sorcerer" && player.level >= 2,
  },
  "convert-spell-slot": {
    label: "Convertir un emplacement en points",
    requires: (player) => player.classId === "sorcerer" && player.level >= 2,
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

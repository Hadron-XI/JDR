// Registre des réactions à cases à cocher (docs/adr/classes/rogue.md,
// chantier "Réactions") — même principe que bonus-actions.js : un joueur
// active/désactive à l'avance depuis sa fiche (POST /reactions), le serveur
// applique automatiquement le déclencheur si la case est cochée au moment où
// il survient. Introduit pour Esquive expéditive (Uncanny Dodge, Voleur) —
// l'architecture requête/réponse de ce jeu ne permet pas une "vraie" réaction
// déclenchée en plein calcul serveur (pas d'aller-retour au joueur en cours
// de résolution d'une attaque monstre). Distinct du panneau "Auras" (Paladin,
// docs/adr/classes/paladin.md) : les auras sont passives et toujours actives,
// pas un choix à cocher — pas un troisième bénéficiaire de ce registre.
const data = require("./data");

// Pure (pas de gameState) — un bouclier est un objet d'équipement de
// catégorie "armor" avec armorCategory === "Shield" (voir
// game-state.js#computePlayerArmorClass, même détection dupliquée ici pour
// rester un module pur comme le reste de ce fichier).
function hasShieldEquipped(player) {
  const equipment = data.get("equipment");
  return (player.inventory || []).some((inst) => inst.equipped && equipment[inst.itemId]?.armorCategory === "Shield");
}

const REACTION_DEFINITIONS = {
  "uncanny-dodge": {
    label: "Esquive expéditive",
    requires: (player) => player.classId === "rogue" && player.level >= 5,
  },
  // Indomptable (Guerrier, docs/adr/classes/fighter.md chantier 3) — pas une
  // vraie réaction RAW (aucune action associée, juste "une fois par long
  // repos"), mais le même besoin d'un choix déclaré à l'avance plutôt qu'en
  // plein calcul serveur justifie de réutiliser ce registre : relance forcée
  // d'un jet de sauvegarde raté (gm.js#resolveMonsterAreaSave), tant qu'il
  // reste des charges.
  indomitable: {
    label: "Indomptable",
    requires: (player) => player.classId === "fighter" && (player.resources?.indomitable?.current ?? 0) > 0,
  },
  // Protection (style de combat, docs/adr/classes/fighter.md chantier 5) —
  // désavantage à une attaque de monstre contre un AUTRE joueur, si bouclier
  // équipé. Simplification assumée (documentée dans fighter.md) : aucune
  // notion de distance/positionnement dans ce moteur, s'applique donc à
  // n'importe quel autre joueur du combat, pas seulement un allié adjacent à
  // 5 pieds comme le texte RAW strict.
  protection: {
    label: "Protection",
    requires: (player) => player.classId === "fighter" && (player.feats || []).includes("protection") && hasShieldEquipped(player),
  },
  // Déviation de projectiles (Deflect Missiles, Moine, docs/adr/classes/
  // monk.md chantier 4) — réduit les dégâts d'une attaque à distance
  // encaissée de 1d10 + mod DEX + niveau (plancher 0), voir gm.js#resolveMonsterTurn.
  "deflect-missiles": {
    label: "Déviation de projectiles",
    requires: (player) => player.classId === "monk" && player.level >= 3,
  },
  // Coup de chance (Stroke of Luck, Voleur niveau 20, docs/adr/classes/
  // rogue.md) — pas une vraie réaction RAW (1×/repos court, aucune action
  // associée), même précédent qu'Indomptable (Guerrier) : réutilise ce
  // registre pour un choix déclaré à l'avance plutôt qu'en plein calcul
  // serveur. Transforme un jet d'attaque OU de compétence raté en réussite.
  "stroke-of-luck": {
    label: "Coup de chance",
    requires: (player) => player.classId === "rogue" && player.level >= 20 && (player.resources?.strokeOfLuck?.current ?? 0) > 0,
  },
  // Chance du Sombre Mécène (Dark One's Own Luck, Occultiste Fiélon niveau 6,
  // docs/adr/classes/warlock.md 2b) — RAW s'utilise après avoir vu le jet
  // initial ; simplification assumée (comme Indomptable) : déclarée à
  // l'avance, ajoute systématiquement 1d10 plutôt que conditionné à la vue
  // du résultat. Voir gm.js#darkOnesOwnLuckBonusDiceFor.
  "dark-ones-own-luck": {
    label: "Chance du Sombre Mécène",
    requires: (player) =>
      player.classId === "warlock" && player.subclass === "fiend" && player.level >= 6 && (player.resources?.darkOnesOwnLuck?.current ?? 0) > 0,
  },
};

function reactionDefinition(id) {
  return REACTION_DEFINITIONS[id] || null;
}

module.exports = { REACTION_DEFINITIONS, reactionDefinition, hasShieldEquipped };

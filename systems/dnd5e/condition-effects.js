// Mapping mécanique des états/conditions de combat (phase 16) —
// data/conditions.json (import SRD) reste purement descriptif, comme
// data/spells.json ; les conséquences mécaniques que nous choisissons de
// modéliser vivent ici, écrites à la main, sur le même principe que
// resources.js/rules-engine.js. Voir
// docs/adr/systemes_jeu_multiples/16-phase-16-fondation-conditions-de-combat.md
// pour le périmètre exact (volontairement restreint aux besoins des sorts
// audités : Bless, Shield of Faith, Command, Hold Person, Renvoi des
// morts-vivants).

// Conditions SRD avec un effet mécanique modélisé ici. Simplifications
// assumées : frightened ne suit pas la ligne de vue vers la source de peur
// (actif tant que l'effet est posé) ; charmed n'a aucune conséquence
// automatisée (empêcher de cibler le charmeur nécessiterait une notion de
// source opposable au ciblage, hors périmètre).
const CONDITION_EFFECTS = {
  frightened: { label: "Effrayé", mods: { disadvantageOnAttackRolls: true } },
  charmed: { label: "Charmé", mods: {} },
  paralyzed: { label: "Paralysé", mods: { preventsAction: true, advantageForAttackersAgainst: true } },
  restrained: { label: "Entravé", mods: { disadvantageOnAttackRolls: true, advantageForAttackersAgainst: true } },
  // Invisible (docs/adr/classes/ranger.md, brique transversale pour Feral
  // Senses) : symétrique de paralyzed/restrained (advantageForAttackersAgainst
  // dans l'autre sens) — deux nouveaux mods, pas de nouveau concept.
  // disadvantageForAttackersAgainst : quiconque l'attaque a désavantage.
  // advantageOnAttackRolls : ses propres attaques ont l'avantage (persistant,
  // tant que l'effet est posé — distinct de advantageOnNextAttack/
  // consumedOnNextAttack de Se cacher, qui se consomme au premier coup).
  invisible: { label: "Invisible", mods: { disadvantageForAttackersAgainst: true, advantageOnAttackRolls: true } },
};

// Buffs génériques qui ne sont pas des conditions SRD répertoriées dans
// conditions.json (bénéfice, pas un état subi) — id interne dédié plutôt
// qu'un id de conditions.json.
const BUFF_EFFECTS = {
  bless: { label: "Béni", mods: { attackRollBonusDice: "1d4", savingThrowBonusDice: "1d4" } },
  "shield-of-faith": { label: "Bouclier de la foi", mods: { acBonus: 2 } },
};

// Résout la définition (label + mods) d'un effet par son id — cherche d'abord
// parmi les conditions SRD modélisées, puis les buffs internes ; renvoie null
// si l'id est inconnu (balise [ETAT:...] à ignorer silencieusement, même
// tolérance que [OBJET:...]/[PV:...] sur un id invalide).
function effectDefinition(effectId) {
  return CONDITION_EFFECTS[effectId] || BUFF_EFFECTS[effectId] || null;
}

module.exports = { CONDITION_EFFECTS, BUFF_EFFECTS, effectDefinition };

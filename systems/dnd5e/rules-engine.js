// Moteur de règles D&D 5E — fonctions pures, aucun état de partie ici.
// Contrairement au système léger, la résolution numérique se fait en code :
// le MJ IA recevra ces résultats déjà calculés à mettre en scène plutôt que
// d'arbitrer les chiffres lui-même (voir docs/adr/systemes_jeu_multiples/00-contexte-et-decision.md).

const data = require("./data");

// Le bonus de maîtrise par niveau est en réalité indépendant de la classe,
// mais dupliqué par classe dans le dataset importé (data/levels.json) — on
// utilise une classe non-lanceuse de sorts présente à tous les niveaux 1-20
// comme simple point d'ancrage pour la lecture.
const PROFICIENCY_BONUS_ANCHOR_CLASS = "fighter";

// Seuils d'XP cumulés par niveau (table PHB "Beyond 1st Level"). Cette table
// est absente du dataset importé — data/levels.json est indexé par classe et
// ne contient pas de seuil d'XP générique — donc recopiée ici en dur plutôt
// que lue depuis data/, contrairement au bonus de maîtrise et aux
// emplacements de sorts. Index = niveau (1-20) ; index 0 inutilisé.
const XP_THRESHOLDS = [
  0, 0, 300, 900, 2700, 6500, 14000, 23000, 34000, 48000, 64000,
  85000, 100000, 120000, 140000, 165000, 195000, 225000, 265000, 305000, 355000,
];

/** Modificateur de caractéristique 5E. abilityModifier(8) === -1, abilityModifier(20) === 5 */
function abilityModifier(score) {
  return Math.floor((score - 10) / 2);
}

/** Bonus de maîtrise pour un niveau (1-20), lu depuis data/levels.json. */
function proficiencyBonus(level) {
  const levels = data.get("levels");
  const entry = levels[`${PROFICIENCY_BONUS_ANCHOR_CLASS}-${level}`];
  if (!entry) throw new Error(`Niveau invalide pour le bonus de maîtrise : ${level}`);
  return entry.profBonus;
}

/**
 * Classe d'armure effective à partir de l'équipement porté et du modificateur de DEX.
 * @param {{ dexterityScore: number, armor?: { armorClass: { base: number, dexBonus: boolean, maxBonus?: number } } | null, hasShield?: boolean }} character
 */
function armorClass({ dexterityScore, armor = null, hasShield = false }) {
  const dexMod = abilityModifier(dexterityScore);
  const base = armor ? armor.armorClass.base : 10;
  const dexAllowed = armor ? armor.armorClass.dexBonus : true;
  const maxBonus = armor?.armorClass.maxBonus;
  const dexContribution = !dexAllowed ? 0 : typeof maxBonus === "number" ? Math.min(dexMod, maxBonus) : dexMod;
  return base + dexContribution + (hasShield ? 2 : 0);
}

function rollD20() {
  return 1 + Math.floor(Math.random() * 20);
}

/**
 * Lance une expression de dés au format SRD ("1d6+2", "2d8", "1d4-1") et
 * renvoie le total. Format identique à celui déjà présent dans
 * data/monsters.json#actions[].damage[].damageDice.
 * @param {{ critical?: boolean, rerollBelow?: number }} [opts] - critical:
 * double le nombre de dés lancés (RAW 5E : on double les dés, pas le
 * modificateur fixe). rerollBelow : relance UNE fois chaque dé dont le
 * résultat est strictement inférieur à ce seuil, garde le second jet même
 * s'il est pire (Combat en armes lourdes, talent, phase 20 : seuil 3, relance
 * les 1 et 2) — 0 par défaut, aucune relance.
 */
function rollDice(diceString, { critical = false, rerollBelow = 0 } = {}) {
  const match = /^(\d+)d(\d+)([+-]\d+)?$/.exec(String(diceString).trim());
  if (!match) throw new Error(`Format de dés invalide : "${diceString}"`);
  const [, countStr, facesStr, modStr] = match;
  const count = parseInt(countStr, 10) * (critical ? 2 : 1);
  const faces = parseInt(facesStr, 10);
  const modifier = modStr ? parseInt(modStr, 10) : 0;
  let total = 0;
  for (let i = 0; i < count; i++) {
    let result = 1 + Math.floor(Math.random() * faces);
    if (result < rerollBelow) result = 1 + Math.floor(Math.random() * faces);
    total += result;
  }
  return total + modifier;
}

/** Jet d'initiative 5E : 1d20 + modificateur de DEX (pas Sagesse — voir README).
 * @param {{ alertBonus?: number }} [opts] - alertBonus : bonus de maîtrise
 * additionné si le personnage a le talent Alert (phase 20), 0 sinon. */
function rollInitiative(dexterityScore, { alertBonus = 0 } = {}) {
  return rollD20() + abilityModifier(dexterityScore) + alertBonus;
}

/**
 * Jet d'attaque. Un 20 naturel touche toujours (et critique) ; un 1 naturel
 * rate toujours, même si le total dépasserait la CA.
 * @param {{ attackBonus: number, targetAC: number, bonusDice?: string[],
 * advantage?: boolean, disadvantage?: boolean }} p - bonusDice : dés
 * supplémentaires à ajouter au total (ex. "1d4" pour Bless, phase 16, relancé
 * à chaque jet plutôt qu'une valeur figée, RAW) ; advantage/disadvantage :
 * si les deux sont vrais ou tous deux faux, s'annulent (RAW), sinon on lance
 * 2d20 et on garde le meilleur (avantage) ou le pire (désavantage).
 */
function resolveAttackRoll({ attackBonus, targetAC, bonusDice = [], advantage = false, disadvantage = false }) {
  let roll = rollD20();
  const rollMode = advantage !== disadvantage ? (advantage ? "advantage" : "disadvantage") : "normal";
  if (rollMode !== "normal") {
    const second = rollD20();
    roll = rollMode === "advantage" ? Math.max(roll, second) : Math.min(roll, second);
  }
  const bonusRoll = bonusDice.reduce((sum, dice) => sum + rollDice(dice), 0);
  const total = roll + attackBonus + bonusRoll;
  const critical = roll === 20;
  const hit = critical || (roll !== 1 && total >= targetAC);
  return { roll, total, hit, critical, bonusRoll, rollMode };
}

/**
 * Jet de sauvegarde. Écart volontaire au RAW 5E (house rule demandée en
 * session) : un 20 naturel réussit toujours, un 1 naturel échoue toujours,
 * même si le total franchirait/manquerait la DD — même règle universelle que
 * pour les jets d'attaque (resolveAttackRoll), appliquée ici aussi.
 * @param {{ modifier: number, dc: number, bonusDice?: string[],
 * advantage?: boolean, disadvantage?: boolean }} p - mêmes mécaniques
 * bonusDice/avantage/désavantage que resolveAttackRoll (phase 16).
 */
function resolveSavingThrow({ modifier, dc, bonusDice = [], advantage = false, disadvantage = false }) {
  let roll = rollD20();
  const rollMode = advantage !== disadvantage ? (advantage ? "advantage" : "disadvantage") : "normal";
  if (rollMode !== "normal") {
    const second = rollD20();
    roll = rollMode === "advantage" ? Math.max(roll, second) : Math.min(roll, second);
  }
  const bonusRoll = bonusDice.reduce((sum, dice) => sum + rollDice(dice), 0);
  const total = roll + modifier + bonusRoll;
  const critical = roll === 20;
  const success = critical || (roll !== 1 && total >= dc);
  return { roll, total, success, critical, bonusRoll, rollMode };
}

/** Le joueur est-il maîtrisé dans cette compétence (classe et/ou background choisis à la création) ? */
function hasSkillProficiency(player, skillIndex) {
  return (player.skillProficiencies || []).includes(skillIndex);
}

/**
 * Test de compétence mécanisé (phase 5, moteur de jets de compétence) :
 * résout le modificateur (caractéristique + bonus de maîtrise si applicable)
 * puis réutilise resolveSavingThrow comme moteur générique d20+modificateur
 * vs DC — même principe déjà en place pour resolveHideBonusAction (gm.js),
 * pas de logique de dé dupliquée ici.
 * @returns {{ roll: number, total: number, success: boolean, critical: boolean,
 * bonusRoll: number, rollMode: string, modifier: number, abilityKey: string }}
 */
function resolveSkillCheck(player, skillIndex, dc) {
  const skill = data.get("skills")[skillIndex];
  if (!skill) throw new Error(`Compétence inconnue : ${skillIndex}`);
  const abilityKey = skill.abilityScore.index;
  const modifier =
    abilityModifier(player.abilityScores[abilityKey]) +
    (hasSkillProficiency(player, skillIndex) ? proficiencyBonus(player.level) : 0);
  const result = resolveSavingThrow({ modifier, dc });
  return { ...result, modifier, abilityKey };
}

/**
 * Emplacements de sorts disponibles pour une classe à un niveau donné, ou
 * `null` si cette classe ne lance pas de sorts (pas de bloc `spellcasting`
 * pour cette entrée dans data/levels.json).
 */
function spellSlotsForLevel(className, level) {
  const levels = data.get("levels");
  const entry = levels[`${className}-${level}`];
  if (!entry) throw new Error(`Combinaison classe/niveau inconnue : ${className}-${level}`);
  return entry.spellcasting || null;
}

/** Seuil d'XP cumulé requis pour atteindre `level` (1-20). */
function xpThresholdForLevel(level) {
  if (level < 1 || level > 20) throw new Error(`Niveau hors bornes : ${level}`);
  return XP_THRESHOLDS[level];
}

/** Niveau (1-20) correspondant à un total d'XP cumulé. */
function levelForXp(xp) {
  let level = 1;
  for (let l = 1; l <= 20; l++) {
    if (xp >= XP_THRESHOLDS[l]) level = l;
  }
  return level;
}

/** Vrai pour les classes qui apprennent un nombre fixe de sorts connus (donc
 * peuvent aussi en échanger un à la montée de niveau, RAW) — par opposition
 * à celles qui préparent parmi toute leur liste (Clerc/Druide/Paladin) ou au
 * Magicien (grimoire, mécanique distincte, voir spellsLearnedAtLevel). */
const SPELLS_KNOWN_CLASSES = new Set(["bard", "sorcerer", "warlock", "ranger"]);
function hasFixedSpellsKnown(classId) {
  return SPELLS_KNOWN_CLASSES.has(classId);
}

/** Niveau où une classe obtient sa sous-classe — data/classes.json ne liste
 * que les sous-classes possibles, sans niveau de déblocage ; déduit du
 * minimum de `level` parmi les entrées data/levels.json qui portent un champ
 * `subclass` pour cette classe (ex. cleric → life-1 → niveau 1). */
function subclassUnlockLevel(classId) {
  const levels = data.get("levels");
  const matches = Object.values(levels).filter((e) => e.subclass && e.class.index === classId);
  if (matches.length === 0) throw new Error(`Aucune sous-classe trouvée pour la classe : ${classId}`);
  return Math.min(...matches.map((e) => e.level));
}

/** Nombre de nouveaux sorts appris entre deux niveaux. 0 pour les classes qui
 * préparent (Clerc/Druide/Paladin) ou ne lancent pas de sorts. Magicien : pas
 * de champ spellsKnown dans le dataset (grimoire, pas sorts "connus" figés) —
 * formule RAW en dur, +2 par niveau au-delà du 1er (même principe que
 * layOnHands/bardicInspiration dans systems/dnd5e/resources.js). */
function spellsLearnedAtLevel(classId, fromLevel, toLevel) {
  if (classId === "wizard") {
    return Math.max(0, toLevel - Math.max(fromLevel, 1)) * 2;
  }
  if (!hasFixedSpellsKnown(classId)) return 0;
  const levels = data.get("levels");
  const fromKnown = levels[`${classId}-${fromLevel}`]?.spellcasting?.spellsKnown || 0;
  const toKnown = levels[`${classId}-${toLevel}`]?.spellcasting?.spellsKnown || 0;
  return Math.max(0, toKnown - fromKnown);
}

/** Delta de bonus ASI entre deux niveaux — abilityScoreBonuses est CUMULATIF
 * dans le dataset (ex. Guerrier : 0,0,0,1,1,2,2,3 aux niveaux 1-8), un simple
 * "> 0" redéclencherait le choix à chaque niveau après le premier seuil
 * franchi, pas seulement au palier. */
function asiGrantedAtLevel(classId, fromLevel, toLevel) {
  const levels = data.get("levels");
  const from = levels[`${classId}-${fromLevel}`]?.abilityScoreBonuses || 0;
  const to = levels[`${classId}-${toLevel}`]?.abilityScoreBonuses || 0;
  return Math.max(0, to - from);
}

/**
 * Nombre de sorts à choisir à la CRÉATION d'un personnage de niveau 1
 * (phase 3, éditeur de création) — distinct de `spellsLearnedAtLevel`, qui
 * calcule un delta entre deux niveaux déjà atteints (montée de niveau), pas
 * le nombre de départ. Le Magicien n'a pas de champ `spellcasting.spellsKnown`
 * dans le dataset (lanceur préparant à grimoire) : la valeur SRD standard de
 * 6 sorts de niveau 1 au choix dans le grimoire de départ est donc en dur ici,
 * à défaut d'une donnée équivalente à lire. Les lanceurs préparants
 * (clerc/druide/paladin) renvoient 0 : ils préparent leurs sorts au jour le
 * jour parmi toute leur liste de classe, pas de choix figé à la création.
 */
function startingSpellsKnown(classId) {
  if (classId === "wizard") return 6;
  if (!hasFixedSpellsKnown(classId)) return 0;
  const levels = data.get("levels");
  return levels[`${classId}-1`]?.spellcasting?.spellsKnown || 0;
}

module.exports = {
  abilityModifier,
  proficiencyBonus,
  armorClass,
  resolveAttackRoll,
  resolveSavingThrow,
  hasSkillProficiency,
  resolveSkillCheck,
  spellSlotsForLevel,
  xpThresholdForLevel,
  levelForXp,
  rollDice,
  rollInitiative,
  hasFixedSpellsKnown,
  subclassUnlockLevel,
  spellsLearnedAtLevel,
  startingSpellsKnown,
  asiGrantedAtLevel,
};

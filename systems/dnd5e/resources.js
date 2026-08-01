// Ressources de classe D&D 5E (Rage, Ki, Channel Divinity...) — fonctions
// pures, aucun état de partie ici. Voir
// docs/adr/systemes_jeu_multiples/06-phase-6-ressources-de-classe.md pour la
// conception détaillée (phase 6 : fondation seulement, pas de consommation
// en jeu, pas d'affichage, pas de repos court/long — phases 7-10).

const data = require("./data");
const { abilityModifier, spellSlotsForLevel } = require("./rules-engine");

function levelEntry(classId, level) {
  const entry = data.get("levels")[`${classId}-${level}`];
  if (!entry) throw new Error(`Combinaison classe/niveau inconnue : ${classId}-${level}`);
  return entry;
}

const RESOURCE_DEFINITIONS = {
  // Rage (phase 24) : le bonus de dégâts est câblé (bonus-actions.js "rage" +
  // gm.js#resolvePlayerAttack, mod damageBonus). La résistance aux dégâts
  // contondants/perforants/tranchants encaissés (volet défensif RAW) est
  // volontairement différée : applyCombatDamage (game-state.js) ne reçoit
  // aujourd'hui aucun type de dégâts, il faudrait le faire transiter depuis
  // resolveMonsterTurn ET resolveMonsterAreaSave (deux points d'entrée,
  // potentiellement un changement de contrat de balise [ZONE:...]) — chantier
  // séparé, pas un oubli.
  barbarian: [
    {
      key: "rage",
      label: "Points de Rage",
      restoredBy: "long",
      maxForLevel: (level) => levelEntry("barbarian", level).classSpecific.rageCount,
    },
  ],
  monk: [
    {
      key: "ki",
      label: "Points de Ki",
      restoredBy: "short",
      maxForLevel: (level) => levelEntry("monk", level).classSpecific.kiPoints,
    },
  ],
  cleric: [
    {
      key: "channelDivinity",
      label: "Channel Divinity",
      restoredBy: "short",
      maxForLevel: (level) => levelEntry("cleric", level).classSpecific.channelDivinityCharges,
    },
  ],
  sorcerer: [
    {
      key: "sorceryPoints",
      label: "Points de Sorcellerie",
      // RAW strict (repos long) — la house rule "100% au repos court, tous
      // niveaux" initialement actée en session a été retirée lors du chantier
      // docs/adr/classes/sorcerer.md #3 (Sorcerous Restoration) : elle rendait
      // cette feature de niveau 20 structurellement invisible (le pool était
      // déjà entièrement restauré à CHAQUE repos court avant même d'ajouter
      // +4). Décision actée avec Nathan : retour au RAW strict, Sorcerous
      // Restoration (+4 au repos court, niveau 20 uniquement) redevient le
      // SEUL mécanisme de restauration partielle au repos court — voir
      // server.js#POST /rest.
      restoredBy: "long",
      maxForLevel: (level) => levelEntry("sorcerer", level).classSpecific.sorceryPoints,
    },
  ],
  // Pas de champ dédié dans data/levels/levels-bard.json (bardicInspirationDie
  // ne donne que la taille du dé, pas un nombre d'usages) — RAW, le nombre
  // d'usages d'Inspiration bardique est le modificateur de CHA (min 1).
  bard: [
    {
      key: "bardicInspiration",
      label: "Inspiration bardique",
      // Écart volontaire au RAW (repos long uniquement) : la liste de
      // fonctionnalités d'origine place explicitement le Barde au court
      // repos — house rule actée en session, pas un oubli.
      restoredBy: "short",
      maxForLevel: (_level, abilityScores) => Math.max(1, abilityModifier(abilityScores?.cha ?? 10)),
    },
  ],
  // Pas de champ dédié dans data/levels/levels-paladin.json (seule clé
  // classSpecific présente est auraRange) — RAW, le pool d'Apposition des
  // mains vaut niveau × 5.
  paladin: [
    {
      key: "layOnHands",
      label: "Apposition des mains",
      restoredBy: "long",
      maxForLevel: (level) => level * 5,
    },
    // Toucher purificateur (Cleansing Touch, Paladin niveau 14, docs/adr/
    // classes/paladin.md) — pas de champ dédié dans les données de niveau
    // (comme layOnHands ci-dessus) : mod CHA (min 1) usages/repos long, dès
    // le niveau 14 uniquement.
    {
      key: "cleansingTouch",
      label: "Toucher purificateur",
      restoredBy: "long",
      maxForLevel: (level, abilityScores) => (level >= 14 ? Math.max(1, abilityModifier(abilityScores?.cha ?? 10)) : 0),
    },
  ],
  // Le Magicien n'a qu'UNE SEULE ressource de restauration magique (Arcane
  // Recovery), reconstituée uniquement au long repos — la liste de
  // fonctionnalités d'origine la citait par erreur deux fois (une fois au
  // court repos, une fois au long) ; correction actée en session, voir l'ADR
  // en tête de fichier.
  wizard: [
    {
      key: "arcaneRecovery",
      label: "Récupération arcanique",
      restoredBy: "long",
      maxForLevel: (level) => levelEntry("wizard", level).classSpecific.arcaneRecoveryLevels,
    },
    // Sorts signature (Signature Spell, Magicien niveau 20, docs/adr/classes/
    // wizard.md chantier 4) — RAW un sort signature rechargé au repos court
    // OU long "each" (indépendamment l'un de l'autre), simplifié ici en un
    // pool PARTAGÉ de 2 charges plutôt que 1 charge indépendante par sort
    // choisi (permettrait en théorie de relancer deux fois le même sort
    // signature plutôt qu'une fois chacun) — écart mineur assumé, même style
    // de simplification que les autres ressources à pool de ce fichier.
    {
      key: "signatureSpellUses",
      label: "Sorts signature",
      restoredBy: "short",
      maxForLevel: (level) => (level >= 20 ? 2 : 0),
    },
  ],
  // Coup de chance (Stroke of Luck, Voleur niveau 20, docs/adr/classes/rogue.md)
  // — 1 charge fixe RAW, jamais avant le niveau 20 (pas de champ classSpecific
  // dédié, comme wildShape/layOnHands ci-dessus).
  rogue: [
    {
      key: "strokeOfLuck",
      label: "Coup de chance",
      restoredBy: "short",
      maxForLevel: (level) => (level >= 20 ? 1 : 0),
    },
  ],
  // Forme sauvage (Wild Shape, docs/adr/classes/druid.md) : 2 charges fixes
  // RAW dès le niveau 2, restaurées au repos court (couvre aussi le long,
  // comme les autres ressources restoredBy: "short" de ce fichier). Pas de
  // champ classSpecific correspondant dans les données de niveau (contrairement
  // à wildShapeMaxCr/wildShapeSwim/wildShapeFly, qui gouvernent les FORMES
  // disponibles, pas le nombre de charges) — RAW ne varie jamais, valeur figée
  // en dur comme layOnHands ci-dessus.
  druid: [
    {
      key: "wildShape",
      label: "Forme sauvage",
      restoredBy: "short",
      maxForLevel: (level) => (level >= 2 ? 2 : 0),
    },
    // Natural Recovery (Cercle de la Terre, docs/adr/classes/druid.md) —
    // budget de niveaux d'emplacements de sorts dépensés à régénérer,
    // plafonné à la moitié du niveau de Druide (arrondi au sup), dès le
    // niveau 6. RAW : utilisable UNE FOIS PAR JOUR, à l'occasion d'un repos
    // court — mais c'est `restoredBy` qui gouverne la cadence de
    // RÉGÉNÉRATION du budget (pas le moment où l'usage est légal), donc
    // "long" ici comme arcaneRecovery (Magicien) : un seul cycle de long
    // repos = un seul rechargement, quel que soit le nombre de repos courts
    // pris entre-temps (repos court = simplement quand la route peut être
    // appelée, voir POST /natural-recovery, calquée sur /arcane-recovery).
    // Un seul Cercle existe dans le dataset actuel (land, voir classes.json)
    // — la vérification `player.subclass === "land"` reste faite
    // explicitement côté route, pas ici, par fidélité RAW si jamais un
    // second Cercle est ajouté au dataset SRD.
    {
      key: "naturalRecovery",
      label: "Natural Recovery",
      restoredBy: "long",
      maxForLevel: (level) => (level >= 6 ? Math.ceil(level / 2) : 0),
    },
  ],
  // Second Wind (Guerrier, docs/adr/classes/fighter.md) : montant une formule
  // (1d10 + niveau), pas une valeur de table — seule la charge (1 usage) est
  // à suivre ici, restaurée au repos court (couvre aussi le long, comme les
  // autres ressources restoredBy: "short" de ce fichier).
  fighter: [
    { key: "secondWind", label: "Second souffle", restoredBy: "short", maxForLevel: () => 1 },
    // Action Surge (docs/adr/classes/fighter.md chantier 2) : donnée déjà
    // présente dans classSpecific.actionSurges (0/1/2 aux niveaux 1/2/17),
    // restaurée au repos court comme Second Wind (RAW).
    {
      key: "actionSurges",
      label: "Action Surge",
      restoredBy: "short",
      maxForLevel: (level) => levelEntry("fighter", level).classSpecific.actionSurges,
    },
    // Indomptable (docs/adr/classes/fighter.md chantier 3) — RAW restauré au
    // repos LONG uniquement, contrairement aux deux ressources ci-dessus.
    {
      key: "indomitable",
      label: "Indomptable",
      restoredBy: "long",
      maxForLevel: (level) => levelEntry("fighter", level).classSpecific.indomitableUses,
    },
  ],
  // Arcanums mystiques (phase 18) : pas un pool de charges, un booléen
  // disponible/consommé (0 ou 1) par palier 6-9, castable une fois sans
  // dépenser d'emplacement de sort classique, regagné au repos long. Absent
  // des emplacements générés par spellSlotDefinitionsForClass (le Pact Magic
  // du Occultiste plafonne réellement à des emplacements de niveau 5).
  warlock: [
    {
      key: "mysticArcanum6",
      label: "Arcanum mystique (niveau 6)",
      restoredBy: "long",
      maxForLevel: (level) => levelEntry("warlock", level).classSpecific.mysticArcanumLevel6,
    },
    {
      key: "mysticArcanum7",
      label: "Arcanum mystique (niveau 7)",
      restoredBy: "long",
      maxForLevel: (level) => levelEntry("warlock", level).classSpecific.mysticArcanumLevel7,
    },
    {
      key: "mysticArcanum8",
      label: "Arcanum mystique (niveau 8)",
      restoredBy: "long",
      maxForLevel: (level) => levelEntry("warlock", level).classSpecific.mysticArcanumLevel8,
    },
    {
      key: "mysticArcanum9",
      label: "Arcanum mystique (niveau 9)",
      restoredBy: "long",
      maxForLevel: (level) => levelEntry("warlock", level).classSpecific.mysticArcanumLevel9,
    },
    // Chance du Sombre Mécène (Dark One's Own Luck, Occultiste Fiélon niveau
    // 6, docs/adr/classes/warlock.md 2b) — pas de champ dédié dans les
    // données de niveau, RAW ne varie jamais (1 charge fixe). Gating de
    // sous-classe (Fiélon uniquement) fait explicitement côté reactions.js,
    // maxForLevel ne reçoit pas ce paramètre (même limite que les autres
    // ressources de ce fichier, voir Préserver la vie/Clerc).
    {
      key: "darkOnesOwnLuck",
      label: "Chance du Sombre Mécène",
      restoredBy: "short",
      maxForLevel: (level) => (level >= 6 ? 1 : 0),
    },
    // Précipité en Enfer (Hurl Through Hell, Occultiste Fiélon niveau 14,
    // docs/adr/classes/warlock.md 2d) — même principe, restauré au repos long.
    {
      key: "hurlThroughHell",
      label: "Précipité en Enfer",
      restoredBy: "long",
      maxForLevel: (level) => (level >= 14 ? 1 : 0),
    },
  ],
};

// Génère les définitions d'emplacements de sorts d'une classe (paliers 1-9)
// à partir de rules-engine#spellSlotsForLevel — contrairement aux ressources
// de classe ci-dessus (table figée à la main), le nombre de paliers et leurs
// maximums varient par classe ET par niveau, donc générés dynamiquement.
// Scanne tous les niveaux 1-20 (pas un seul) : levels-ranger.json niveau 1 a
// un bloc spellcasting présent mais entièrement à 0 (pas de sorts avant le
// niveau 2) — se fier à un seul niveau sous-détecterait les paliers réels.
function spellSlotDefinitionsForClass(classId) {
  const tiersEverActive = new Set();
  for (let level = 1; level <= 20; level++) {
    const spellcasting = spellSlotsForLevel(classId, level);
    if (!spellcasting) continue;
    for (let tier = 1; tier <= 9; tier++) {
      if ((spellcasting[`spellSlotsLevel${tier}`] || 0) > 0) tiersEverActive.add(tier);
    }
  }
  // Occultiste (Pact Magic) : seule classe dont les emplacements se
  // restaurent au repos court, RAW — tous les autres lanceurs au long repos.
  const restoredBy = classId === "warlock" ? "short" : "long";
  return [...tiersEverActive].sort((a, b) => a - b).map((tier) => ({
    key: `spellSlot${tier}`,
    label: `Emplacements de niveau ${tier}`,
    restoredBy,
    maxForLevel: (level) => spellSlotsForLevel(classId, level)?.[`spellSlotsLevel${tier}`] || 0,
  }));
}

// Ressources accordées par un talent plutôt que par une classe (phase 20) —
// indexées par featId, fusionnées ci-dessous si le talent est présent dans
// player.feats. Un talent peut en théorie s'appliquer à n'importe quelle
// classe, contrairement à RESOURCE_DEFINITIONS (indexé par classe).
const FEAT_RESOURCE_DEFINITIONS = {
  "magic-initiate": [
    {
      key: "magicInitiateCast",
      label: "Sort de niveau 1 (Initié à la magie)",
      restoredBy: "long",
      maxForLevel: () => 1,
    },
  ],
};

/** Définitions de ressources applicables à une classe (ressources de classe figées + emplacements de sorts générés + ressources de talents connus), ou tableau vide si aucune n'est suivie. */
function resourceDefinitionsForClass(classId, feats = []) {
  const featDefs = feats.flatMap((featId) => FEAT_RESOURCE_DEFINITIONS[featId] || []);
  return [...(RESOURCE_DEFINITIONS[classId] || []), ...spellSlotDefinitionsForClass(classId), ...featDefs];
}

/** { [key]: max } pour toutes les ressources d'une classe à un niveau donné. */
function maxResourcesForLevel(classId, level, abilityScores, feats = []) {
  const result = {};
  for (const def of resourceDefinitionsForClass(classId, feats)) {
    result[def.key] = def.maxForLevel(level, abilityScores);
  }
  return result;
}

// Recalcule uniquement les maximums pour le nouveau niveau — ne touche jamais
// aux valeurs `current` déjà présentes (ex: Ki à 0/2 devient 0/3, jamais 3/3).
function applyLevelUp(currentResources, classId, newLevel, abilityScores, feats = []) {
  const maxes = maxResourcesForLevel(classId, newLevel, abilityScores, feats);
  const result = {};
  for (const [key, max] of Object.entries(maxes)) {
    const current = currentResources?.[key]?.current ?? max;
    result[key] = { current, max };
  }
  return result;
}

module.exports = {
  levelEntry,
  RESOURCE_DEFINITIONS,
  FEAT_RESOURCE_DEFINITIONS,
  resourceDefinitionsForClass,
  spellSlotDefinitionsForClass,
  maxResourcesForLevel,
  applyLevelUp,
};

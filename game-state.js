// État du jeu en mémoire RAM.
// Stubs de persistance prêts pour MongoDB / fichier JSON ultérieurement.

const path = require("path");
const legerSystem = require("./systems/leger");
const db = require("./db");
const dnd5eRules = require("./systems/dnd5e/rules-engine");
const dnd5eData = require("./systems/dnd5e/data");
const dnd5eExpertise = require("./systems/dnd5e/expertise");
const dnd5eFavoredEnemy = require("./systems/dnd5e/favored-enemy");
const dnd5eMetamagic = require("./systems/dnd5e/metamagic");
const dnd5eCurrency = require("./systems/dnd5e/currency");
const dnd5eLootEngine = require("./systems/dnd5e/loot-engine");
// Uniquement pour le catalogue normalisé (getItems(), consommé par grantItem
// lors de la distribution de butin de combat, voir endCombat ci-dessous) —
// systems/dnd5e/index.js ne dépend pas de ce module, aucun cycle.
const dnd5eSystem = require("./systems/dnd5e");

const CLASSES = legerSystem.getClasses();

// Palette de couleurs assignées aux joueurs dans l'ordre de création.
const PLAYER_COLORS = ["#b94a3a", "#4a6db9", "#4ab94a", "#c8a020", "#9b4ab9", "#4ab9b9"];

// Combat inactif par défaut — voir docs/adr/systemes_jeu_multiples/04-phase-4-combat.md.
function freshCombat() {
  return {
    active: false,
    round: 0,
    participants: [],
    order: [],
    currentIndex: 0,
    sneakAttackUsedThisTurn: false,
    savageAttackerUsedThisTour: false,
    bonusActionUsedThisTurn: false, // fondation économie d'action bonus (phase 21)
    uncannyDodgeUsedThisTurn: false, // Esquive expéditive (Voleur, docs/adr/classes/rogue.md) — 1×/round, voir advanceTurn()
    actionSurgeUsedThisTurn: false, // Action Surge (Guerrier, docs/adr/classes/fighter.md chantier 2) — 1×/tour même avec plusieurs charges, voir advanceTurn()
    actionSurgeActive: false, // consulté et remis à false par server.js aux points d'appel d'advanceTurn()
    foeSlayerUsedThisTurn: false, // Foe Slayer (Rôdeur, docs/adr/classes/ranger.md) — 1×/tour, voir advanceTurn()
  };
}

function freshState() {
  return {
    started: false,
    finished: false,
    configured: false,
    scenario: null,   // objet scénario choisi par l'admin, peuplé par setupPlayers()
    objective: "",
    players: {},      // peuplé par setupPlayers()
    history: [],      // [{role, content}] — derniers échanges bruts envoyés à Claude
    historySummary: "", // résumé condensé des échanges plus anciens (voir maybeCondenseHistory dans gm.js)
    pendingRollFor: null, // { player } si le MJ a demandé un jet
    pendingItemOffer: null, // { fromPlayer, toPlayer, instanceId, itemId } si une potion attend confirmation de la cible
    lastEvent: null,
    systemId: null,     // "dnd5e" une fois une campagne chargée via loadCampaign(), sinon null (système léger)
    campaignId: null,   // id de la campagne active (table `campaigns`), ou null
    // Fournisseur MJ actif ("anthropic" ou "ollama", voir mj-providers/) —
    // contrairement à systemId, toujours assigné explicitement par
    // setupPlayers()/loadCampaign() (jamais laissé au défaut implicite de
    // freshState()), voir docs/plans/integration-mj-local-ollama.md.
    mjProviderId: "anthropic",
    // Mode développeur (panneau de log technique côté client, voir gm.js#traceCombat
    // et server.js#broadcastDevLog) — comme mjProviderId, toujours assigné
    // explicitement par setupPlayers()/loadCampaign(), jamais laissé au défaut
    // implicite de freshState() en usage réel.
    devMode: false,
    // Trace du dernier tour MJ (contexte envoyé/reçu + calculs de combat
    // structurés), posée par gm.js (askGM/openingNarration/resolveMonsterTurn)
    // quand devMode est actif — même registre que lastSkillCheckRoll/
    // pendingShopOpen : consommée immédiatement par server.js#broadcastDevLog
    // juste après l'appel qui l'a produite, avant tout autre await.
    lastDevTrace: null,
    pendingLevelUp: {},  // { [playerSlug]: {...} } — voir checkLevelUp()
    combat: freshCombat(), // machine à états de combat (dnd5e uniquement) — voir startCombat()
    // Compteur de repos courts restants avant un repos long — compteur de
    // partie, pas par personnage, donc jamais persisté en base (voir
    // docs/adr/systemes_jeu_multiples/09-phase-9-repos.md) : repart à 2 à
    // chaque resetState()/loadCampaign() via freshState(), sans code dédié.
    shortRestsRemaining: 2,
    pendingTarget: null, // { playerId } — cible désignée par [CIBLE:...] pendant un tour de monstre, consommée par resolveMonsterTurn (gm.js)
    pendingPlayerAttack: null, // { targetId } — monstre désigné par [CIBLE:...] pendant le tour d'un joueur, consommé par resolvePlayerAttack (gm.js)
    pendingPlayerSpellTargets: null, // [monsterId, ...] — monstres désignés par [CIBLES:...] (sort à jet de sauvegarde) pendant le tour d'un joueur, consommé par resolvePlayerSpellSave (gm.js)
    freeAction: false, // dnd5e uniquement — le MJ a tagué [TOUR LIBRE] : l'action en cours (question/observation) ne termine pas le tour de combat
    pendingSkillCheck: null, // { player, skillId, dc } — jet de compétence désigné par [JET DE COMPÉTENCE...], consommé par askGM (gm.js), voir docs/adr/creations-et-niveaux/05-phase-5-moteur-jets-competence.md
    lastSkillCheckRoll: null, // { player, value } — d20 cosmétique à rediffuser en dice_roll juste après askGM, consommé par server.js (POST /action, POST /roll)
    // Marchands PNJ (dnd5e uniquement, phase 28) — { [merchantId]: { name, stock: [{itemId, price, quantity}] } },
    // peuplé par loadCampaign() depuis campaignFile.merchants + db.getMerchantsState()
    // (stock entamé, voir db.js). quantity: null = illimité (jamais décompté).
    merchants: {},
    // id du marchand à ouvrir, posé par la balise [BOUTIQUE:id_marchand]
    // (gm.js#parseTags) — même registre que lastSkillCheckRoll ci-dessus,
    // consommé par server.js juste après askGM pour diffuser "shop_open".
    pendingShopOpen: null,
    // Résumé du butin distribué par le dernier endCombat() (phase 29,
    // { totalGoldGp, perPlayerGoldCp, goldRecipients: [playerId,...],
    // items: [{itemId, quantity, playerId}] } ou null si rien trouvé) — même
    // registre que lastSkillCheckRoll, consommé par server.js pour diffuser
    // l'événement SSE "combat_loot".
    lastCombatLoot: null,
    // Progression du réseau de scènes/PNJ enrichi (scénarios enrichis, voir
    // docs/plans/scenarios-enrichis-scenes-pnj.md) — assigné explicitement
    // par setupPlayers()/loadCampaign() via buildInitialScenarioProgress(),
    // jamais laissé au défaut ci-dessous en usage réel (même piège que
    // systemId documenté plus haut). Toujours no-op tant que le scénario/la
    // campagne active n'a pas de champ `scenes`.
    scenarioProgress: { currentSceneId: null, resolvedScenes: [], pnjState: {} },
    // id d'`endings` posé par [FIN:id_fin] (fins multiples, voir plan
    // ci-dessus) — null si la partie n'est pas terminée, ou si elle l'est via
    // [FIN] seul (repli sur scenario.victoryMessage, comportement historique).
    endingId: null,
  };
}

const gameState = freshState();

// Construit l'inventaire de départ d'un joueur à partir du kit de sa classe,
// avec des instanceId frais (utilisé à la création et lors d'un reset).
function buildStartingInventory(startingKit = []) {
  let seq = 1;
  const inventory = [];
  for (const { itemId, quantity } of startingKit) {
    inventory.push({
      instanceId: `${itemId}-${seq++}`,
      itemId,
      quantity: quantity || 1,
      equipped: false,
      state: {},
    });
  }
  return { inventory, inventorySeq: seq };
}

// Génère un instanceId frais pour un joueur donné (butin du MJ, réception d'un don).
function nextInstanceId(player, itemId) {
  player.inventorySeq = (player.inventorySeq || 1) + 1;
  return `${itemId}-${player.inventorySeq}`;
}

// --- Scénarios enrichis : réseau de scènes/PNJ --------------------------
// Voir docs/plans/scenarios-enrichis-scenes-pnj.md. `scenario.scenes` est
// additif et optionnel : un scénario/campagne qui n'en déclare pas (tous les
// scénarios du système léger et campagnes existants aujourd'hui) obtient une
// progression toujours no-op (currentSceneId: null).

// Point d'entrée unique pour initialiser gameState.scenarioProgress —
// appelé explicitement par setupPlayers()/loadCampaign(), jamais laissé au
// défaut implicite de freshState() (même piège documenté pour systemId).
function buildInitialScenarioProgress(scenario) {
  return {
    currentSceneId: scenario?.scenes?.[0]?.id ?? null,
    resolvedScenes: [],
    pnjState: {},
  };
}

// Valide les marchands déclarés dans un fichier de campagne contre son champ
// `pnj` (scénarios enrichis) : chaque merchant doit référencer un `pnjId`
// existant, sinon il est exclu de gameState.merchants — même sévérité que
// les ids inconnus des balises MJ (console.warn + ignoré), mais appliquée
// ici à une erreur d'auteur de campagne plutôt qu'à une sortie du MJ IA.
function validMerchantEntries(merchants, pnj) {
  return (merchants || []).filter((merchant) => {
    if (!merchant.pnjId || (pnj || {})[merchant.pnjId]) return true;
    console.warn(
      `[CAMPAGNE] marchand "${merchant.id}" référence un pnjId inconnu ("${merchant.pnjId}") — marchand ignoré`,
    );
    return false;
  });
}

// --- Monnaie (dnd5e) ---------------------------------------------------
// La monnaie d'un joueur vit dans son inventaire comme des piles d'objets
// empilables ordinaires (copper-piece/silver-piece/gold-piece, voir
// systems/dnd5e/currency.js et data/currency.json), jamais un compteur
// séparé — cohérent avec le reste de l'inventaire (persistance, affichage,
// tri par catégorie).

// Valeur totale du portefeuille d'un joueur, en pièces de cuivre.
function walletValueCp(player) {
  return (player.inventory || []).reduce((sum, inst) => {
    const value = dnd5eCurrency.coinValueCp(inst.itemId);
    return value ? sum + inst.quantity * value : sum;
  }, 0);
}

// Réécrit les (au plus) trois piles de monnaie d'un joueur pour représenter
// newTotalCp (répartition gloutonne, voir currency.js#coinStacksForValueCp)
// — retire d'abord toutes les piles de monnaie existantes puis reconstruit
// depuis zéro, plus simple et plus robuste qu'un ajustement pièce à pièce
// (pas de simulation de "faire l'appoint" entre piles discrètes).
function setWalletValueCp(player, newTotalCp) {
  player.inventory = (player.inventory || []).filter((inst) => !dnd5eCurrency.coinValueCp(inst.itemId));
  for (const { itemId, quantity } of dnd5eCurrency.coinStacksForValueCp(newTotalCp)) {
    player.inventory.push({
      instanceId: nextInstanceId(player, itemId),
      itemId,
      quantity,
      equipped: false,
      state: {},
    });
  }
}

// Ajoute un objet à l'inventaire d'un joueur (empile si empilable, sinon crée
// une nouvelle instance à chaque octroi). Système-agnostique : `catalogItem`
// doit venir du catalogue du système actif (legerSystem.getItems() ou
// dnd5eSystem.getItems(), résolu par l'appelant) — utilisé par la balise MJ
// [OBJET:...] (gm.js), l'achat en boutique et la distribution de butin de
// combat (endCombat ci-dessous).
function grantItem(player, catalogItem, quantity) {
  if (!player.inventory) player.inventory = [];
  if (catalogItem.stackable) {
    const existing = player.inventory.find((inst) => inst.itemId === catalogItem.id && !inst.equipped);
    if (existing) {
      existing.quantity += quantity;
      return;
    }
  }
  player.inventory.push({
    instanceId: nextInstanceId(player, catalogItem.id),
    itemId: catalogItem.id,
    quantity: catalogItem.stackable ? quantity : 1,
    equipped: false,
    state: {},
  });
}

// Réinitialise la partie en conservant la configuration des joueurs.
function resetState() {
  const next = freshState();
  next.configured = gameState.configured;
  // systemId/campaignId doivent survivre au reset — freshState() les remet à
  // null par défaut (système léger), ce qui routait un reset dnd5e vers le
  // prompt système léger et faisait planter buildLegerSystemPrompt() sur des
  // joueurs sans `.stats` (les joueurs dnd5e ont `.abilityScores`).
  next.systemId = gameState.systemId;
  next.campaignId = gameState.campaignId;
  next.mjProviderId = gameState.mjProviderId;
  next.devMode = gameState.devMode;
  // Cloner les joueurs et remettre PV + alive à leur valeur initiale.
  next.players = structuredClone(gameState.players);
  for (const p of Object.values(next.players)) {
    p.hp = p.maxHp;
    p.alive = true;
    p.dying = false;
    p.stable = false;
    p.deathSaves = { successes: 0, failures: 0 };
    // Remettre l'inventaire au kit de départ de la classe (le butin ramassé
    // en jeu ne doit pas survivre à un reset) — système léger uniquement :
    // CLASSES ici est le catalogue léger (legerSystem.getClasses()), les
    // classes dnd5e n'y figurent pas et n'ont pas de notion de startingKit
    // (leur équipement initial vient du fichier de campagne, pas d'un
    // catalogue de classes) — un reset dnd5e laisse donc l'inventaire intact.
    if (gameState.systemId !== "dnd5e") {
      const kit = CLASSES[p.classId]?.startingKit || [];
      const { inventory, inventorySeq } = buildStartingInventory(kit);
      p.inventory = inventory;
      p.inventorySeq = inventorySeq;
    }
  }
  Object.keys(gameState).forEach((key) => delete gameState[key]);
  Object.assign(gameState, next);
}

// Réinitialisation complète (contrairement à resetState(), qui garde la
// config/joueurs) — utilisée quand la campagne active est supprimée
// (DELETE /admin/campaigns/:id) pour retomber sur un état "non configuré"
// plutôt que de laisser gameState pointer vers une campagne qui n'existe
// plus en base.
function clearState() {
  const next = freshState();
  Object.keys(gameState).forEach((key) => delete gameState[key]);
  Object.assign(gameState, next);
}

// Configure les joueurs et le scénario pour une nouvelle partie.
// configs: [{ id, name, character, emoji, hp, maxHp, stats, color, flaw, classId }]
// scenario: objet scénario issu de SCENARIOS
// mjProviderId: "anthropic" (défaut) ou "ollama" — voir mj-providers/,
// assigné explicitement ici (jamais laissé au défaut implicite de freshState()).
// devMode: mode développeur (panneau de log technique), même principe.
function setupPlayers(configs, scenario, mjProviderId = "anthropic", devMode = false) {
  const next = freshState();
  next.configured = true;
  next.scenario = scenario;
  next.objective = scenario.objective;
  next.mjProviderId = mjProviderId;
  next.devMode = devMode;
  next.scenarioProgress = buildInitialScenarioProgress(scenario);
  for (const c of configs) {
    const kit = CLASSES[c.classId]?.startingKit || [];
    const { inventory, inventorySeq } = buildStartingInventory(kit);
    next.players[c.id] = { ...c, alive: true, inventory, inventorySeq, concentration: null };
  }
  Object.keys(gameState).forEach((key) => delete gameState[key]);
  Object.assign(gameState, next);
}

// --- Persistance (stubs) ----------------------------------------------------

function saveState() {
  // TODO: sauvegarder gameState dans MongoDB ou fichier JSON
  // Pour l'instant : no-op
  console.log("[PERSIST] saveState() appelé — non implémenté");
}

function loadState() {
  // TODO: charger depuis stockage persistant
  console.log("[PERSIST] loadState() appelé — non implémenté");
  return null;
}

// Restaure intégralement l'état depuis une sauvegarde (après un chargement admin).
// Remet started à false pour que maybeStartGame() gère la reconnexion des joueurs.
function restoreState(savedState) {
  const next = { ...savedState, started: false };
  Object.keys(gameState).forEach((key) => delete gameState[key]);
  Object.assign(gameState, next);
}

// --- Campagnes D&D 5E persistantes ------------------------------------------
// Voir docs/adr/systemes_jeu_multiples/03-phase-3-persistance-campagne.md.
// Le serveur reste limité à une seule partie active à la fois (gameState
// demeure un singleton RAM) — charger une campagne recharge simplement ce
// singleton depuis les tables `campaigns`/`campaign_characters` plutôt que
// depuis un fichier de sauvegarde brut (`saves`, qui reste le filet
// anti-crash du système léger, inchangé).

// Recalcule inventorySeq à partir d'un inventaire persisté (les instanceId
// suivent la convention `${itemId}-${n}` posée par buildStartingInventory/nextInstanceId).
function seqFromInventory(inventory) {
  let max = 0;
  for (const item of inventory) {
    const match = /-(\d+)$/.exec(item.instanceId || "");
    if (match) max = Math.max(max, parseInt(match[1], 10));
  }
  return max + 1;
}

function isInCombat() {
  return gameState.combat.active;
}

// Détecte un franchissement de seuil d'XP et, hors combat, ouvre le choix de
// montée de niveau (gameState.pendingLevelUp[playerSlug]). Idempotente : ne
// fait rien si le système actif n'est pas dnd5e, si aucun seuil n'est
// franchi, ou si un choix est déjà en attente pour ce joueur. Un seul palier
// à la fois même en cas de saut multi-niveaux (voir POST /level-up qui la
// rappelle après résolution).
function checkLevelUp(playerSlug) {
  const player = gameState.players[playerSlug];
  if (!player || gameState.systemId !== "dnd5e") return false;
  if (gameState.pendingLevelUp[playerSlug]) return false;

  const eligibleLevel = dnd5eRules.levelForXp(player.xp);
  if (eligibleLevel <= player.level) return false;
  if (isInCombat()) return false; // reproposé une fois le combat terminé, voir endCombat()

  const toLevel = player.level + 1;
  const classInfo = dnd5eData.get("classes")[player.classId];
  const subclasses = classInfo.subclasses || [];
  const spellsToLearn = dnd5eRules.spellsLearnedAtLevel(player.classId, player.level, toLevel);

  // Arcanums mystiques (Occultiste, phase 18) : classSpecific.mysticArcanumLevelN
  // (N=6-9) est un booléen 0/1, pas un compteur — non couvert par
  // spellsLearnedAtLevel (spellcasting.spellsKnown n'inclut pas les
  // arcanums). Un palier qui passe de 0 à 1 entre fromLevel et toLevel
  // débloque le choix d'un sort de ce niveau exact, en plus des sorts
  // normalement appris.
  const arcanumLevelsToChoose = [];
  if (player.classId === "warlock") {
    const fromEntry = dnd5eData.get("levels")[`warlock-${player.level}`];
    const toEntry = dnd5eData.get("levels")[`warlock-${toLevel}`];
    for (const tier of [6, 7, 8, 9]) {
      const before = fromEntry?.classSpecific?.[`mysticArcanumLevel${tier}`] || 0;
      const after = toEntry?.classSpecific?.[`mysticArcanumLevel${tier}`] || 0;
      if (before === 0 && after === 1) arcanumLevelsToChoose.push(tier);
    }
  }

  // Invocations occultes (Occultiste, phase 19) : classSpecific.invocationsKnown
  // est un compteur simple (comme spellcasting.spellsKnown), pas un booléen
  // 0/1 comme les arcanums ci-dessus — delta direct entre fromLevel et toLevel.
  let invocationsToChoose = 0;
  if (player.classId === "warlock") {
    const fromKnown = dnd5eData.get("levels")[`warlock-${player.level}`]?.classSpecific?.invocationsKnown || 0;
    const toKnown = dnd5eData.get("levels")[`warlock-${toLevel}`]?.classSpecific?.invocationsKnown || 0;
    invocationsToChoose = Math.max(0, toKnown - fromKnown);
  }

  const pending = {
    playerId: playerSlug,
    fromLevel: player.level,
    toLevel,
    hitDie: classInfo.hitDie,
    fixedHpGain: Math.floor(classInfo.hitDie / 2) + 1,
    spellChoiceRequired: spellsToLearn > 0,
    spellsToLearn,
    // Arcanums mystiques (Occultiste, phase 18) — distinct de spellsToLearn
    // ci-dessus, voir le calcul juste avant la construction de cet objet.
    arcanumChoiceRequired: arcanumLevelsToChoose.length > 0,
    arcanumLevelsToChoose,
    // Invocations occultes (Occultiste, phase 19) — distinct des deux
    // mécanismes ci-dessus.
    invocationChoiceRequired: invocationsToChoose > 0,
    invocationsToChoose,
    // RAW : Barde/Ensorceleur/Occultiste/Rôdeur peuvent échanger un sort
    // connu à chaque montée de niveau, indépendamment du nombre appris ce
    // niveau-là (jamais pour le Magicien, dont le grimoire ne fonctionne pas
    // ainsi, ni pour Clerc/Druide/Paladin, qui préparent au lieu d'apprendre).
    spellSwapAvailable: dnd5eRules.hasFixedSpellsKnown(player.classId),
    // Seuil réel lu depuis data/levels.json (ex. Clerc/Ensorceleur/Occultiste
    // dès le niveau 1, Magicien/Druide au niveau 2) — plus une approximation
    // "niveau 3" pour tout le monde.
    subclassChoiceRequired:
      !player.subclass && subclasses.length > 0 && toLevel >= dnd5eRules.subclassUnlockLevel(player.classId),
    availableSubclasses: subclasses.length > 0 ? subclasses : null,
    asiChoiceRequired: dnd5eRules.asiGrantedAtLevel(player.classId, player.level, toLevel) > 0,
    // Expertise (Voleur niveau 6, Barde niveaux 3/10 — le niveau 1 du Voleur
    // est un choix de création, pas de montée de niveau) — voir
    // docs/adr/classes/rogue.md.
    expertiseChoiceRequired: dnd5eExpertise.expertiseSlotsGrantedAtLevel(player.classId, toLevel) > 0,
    expertiseSlotsToChoose: dnd5eExpertise.expertiseSlotsGrantedAtLevel(player.classId, toLevel),
    // Secrets magiques (Magical Secrets, Barde niveaux 10/14/18, docs/adr/
    // classes/bard.md chantier E) — 2 sorts à chaque occurrence, dans
    // N'IMPORTE QUELLE classe (contrairement à spellChoiceRequired ci-dessus,
    // limité à la liste de la classe du joueur).
    magicalSecretsChoiceRequired: player.classId === "bard" && [10, 14, 18].includes(toLevel),
    // Ennemi juré (Favored Enemy, Rôdeur niveaux 6/14 — le niveau 1 est un
    // choix de création, pas un level-up) — docs/adr/classes/ranger.md.
    favoredEnemyChoiceRequired: dnd5eFavoredEnemy.favoredEnemySlotsGrantedAtLevel(player.classId, toLevel) > 0,
    favoredEnemySlotsToChoose: dnd5eFavoredEnemy.favoredEnemySlotsGrantedAtLevel(player.classId, toLevel),
    // Métamagie (Ensorceleur niveaux 3/10/17, docs/adr/classes/sorcerer.md
    // chantier 2) — metamagicKnown est cumulatif dans les données, delta
    // entre fromLevel/toLevel comme spellsLearnedAtLevel/asiGrantedAtLevel.
    metamagicChoiceRequired: dnd5eRules.metamagicGrantedAtLevel(player.classId, player.level, toLevel) > 0,
    metamagicSlotsToChoose: dnd5eRules.metamagicGrantedAtLevel(player.classId, player.level, toLevel),
  };
  gameState.pendingLevelUp[playerSlug] = pending;

  // Persistance immédiate — survit à un crash en plein choix.
  if (player.campaignCharacterId) {
    db.upsertCampaignCharacter({
      id: player.campaignCharacterId,
      campaignId: gameState.campaignId,
      playerSlug,
      name: player.name,
      class: player.classId,
      level: player.level,
      xp: player.xp,
      hpMax: player.maxHp,
      hpCurrent: player.hp,
      inventory: player.inventory,
      knownSpells: player.knownSpells,
      subclass: player.subclass,
      resources: player.resources,
      abilityScores: player.abilityScores,
      feats: player.feats || [],
      invocations: player.invocations || [],
      // Convention de balise MJ IA anticipée pour le câblage réel en phase 4/5 :
      // [QUETE_PERSO:id_joueur:terminee] mettra à jour personalQuestStatus.
      personalQuestStatus: player.personalQuestStatus,
      source: player.source,
      pendingLevelUp: pending,
      preparedSpells: player.preparedSpells || [],
      expertiseSkills: player.expertiseSkills || [],
      reactionsEnabled: player.reactionsEnabled || [],
      favoredEnemies: player.favoredEnemies || [],
      bonusSavingThrowProficiencies: player.bonusSavingThrowProficiencies || [],
      knownMetamagic: player.knownMetamagic || [],
      fiendishResilienceType: player.fiendishResilienceType || null,
      spellMastery: player.spellMastery || null,
      signatureSpells: player.signatureSpells || [],
      ...campaignDeathFields(player),
    });
  }

  return true;
}

// --- Combat (dnd5e) ----------------------------------------------------------
// Voir docs/adr/systemes_jeu_multiples/04-phase-4-combat.md.

// Classe d'armure d'un joueur à partir de son équipement porté (résolu dans
// le catalogue dnd5e, pas le catalogue léger) et de son modificateur de DEX.
function computePlayerArmorClass(player) {
  const dexScore = player.abilityScores?.dex ?? 10;
  const equipment = dnd5eData.get("equipment");
  let armor = null;
  let hasShield = false;
  for (const inst of player.inventory || []) {
    if (!inst.equipped) continue;
    const item = equipment[inst.itemId];
    if (!item || item.equipmentCategory?.index !== "armor") continue;
    if (item.armorCategory === "Shield") hasShield = true;
    else armor = item;
  }
  const ac = dnd5eRules.armorClass({ dexterityScore: dexScore, armor, hasShield });
  // Défense (style de combat, talent, phase 20) : +1 CA en portant une
  // armure — RAW ne s'applique jamais à mains nues/sans armure (un bouclier
  // seul ne suffit pas).
  const defenseBonus = armor !== null && (player.feats || []).includes("defense") ? 1 : 0;
  // Défense sans armure (Barbare, docs/adr/classes/barbarian.md point 4) :
  // 10 + DEX + CON sans armure — un bouclier reste autorisé (contrairement
  // au Moine, qui perd le bénéfice avec un bouclier équipé).
  const barbarianConBonus =
    armor === null && player.classId === "barbarian" ? dnd5eRules.abilityModifier(player.abilityScores?.con ?? 10) : 0;
  // Défense sans armure (Moine, docs/adr/classes/monk.md point 3) : 10 + DEX
  // + SAG, sans armure NI bouclier — contrairement au Barbare ci-dessus, un
  // bouclier équipé annule intégralement le bénéfice (pas seulement le
  // modificateur de SAG), RAW explicite ("and not wielding a shield").
  const monkWisBonus =
    armor === null && !hasShield && player.classId === "monk"
      ? dnd5eRules.abilityModifier(player.abilityScores?.wis ?? 10)
      : 0;
  return ac + defenseBonus + barbarianConBonus + monkWisBonus;
}

// Arme actuellement équipée par un joueur (résolue dans le catalogue dnd5e),
// ou null s'il n'a aucune arme équipée (attaque à mains nues). S'il a
// plusieurs armes équipées (versatile/double manche), la première trouvée
// dans l'inventaire fait foi — cas rare non modélisé plus finement.
function getEquippedWeapon(player) {
  const equipment = dnd5eData.get("equipment");
  for (const inst of player.inventory || []) {
    if (!inst.equipped) continue;
    const item = equipment[inst.itemId];
    if (item?.equipmentCategory?.index === "weapon") return item;
  }
  return null;
}

// Arme en main secondaire (Combat à deux armes, docs/adr/classes/fighter.md
// chantier 5, prérequis transversal "attaque à l'arme secondaire") — la
// DEUXIÈME arme équipée trouvée dans l'inventaire, symétrique de
// getEquippedWeapon ci-dessus (qui renvoie la première). Null si le joueur
// n'a pas une seconde arme équipée. Ne vérifie PAS ici la propriété "light"
// (RAW : les deux armes doivent être légères pour que l'attaque secondaire
// soit possible) — laissé à l'appelant, comme pour tout autre prérequis
// mécanique (voir server.js#POST /action, bonusAction.id === "offhand-attack").
function getOffhandWeapon(player) {
  const equipment = dnd5eData.get("equipment");
  let seen = 0;
  for (const inst of player.inventory || []) {
    if (!inst.equipped) continue;
    const item = equipment[inst.itemId];
    if (item?.equipmentCategory?.index !== "weapon") continue;
    seen += 1;
    if (seen === 2) return item;
  }
  return null;
}

// --- Forme sauvage (Wild Shape, Druide) — docs/adr/classes/druid.md -------
// Remplace temporairement l'identité de combat (CA/PV/attaque) par celle
// d'une créature du bestiaire — aucun autre effet actif ne fait ça (tous les
// autres sont des bonus additifs par-dessus les stats de base, voir
// condition-effects.js). player.hp/maxHp (les PV humains réels) ne sont
// JAMAIS réécrits par ces fonctions — seul le participant de combat (état
// éphémère de la bataille en cours) porte les PV de la bête, ce qui permet de
// restaurer les PV humains inchangés à la reversion.

// Bascule les champs d'un participant de combat déjà existant (ou en cours de
// construction dans startCombat) vers les stats de la forme bestiale.
function applyWildShapeParticipantFields(participant, player, monster) {
  participant.hp = monster.hitPoints;
  participant.hpMax = monster.hitPoints;
  participant.ac = monster.armorClass?.[0]?.value ?? participant.ac;
  participant.name = `${player.name} (${monster.name})`;
}

// Active la Forme sauvage — décompte la charge, bascule le participant de
// combat si un combat est en cours (hors combat, seul player.wildShapeForm
// est posé ; le participant sera construit avec les bonnes stats dès l'entrée
// en combat, voir startCombat ci-dessous).
function activateWildShape(player, monsterId) {
  const monster = dnd5eData.get("monsters")[monsterId];
  player.wildShapeForm = { monsterId };
  player.resources.wildShape.current -= 1;
  if (gameState.combat.active) {
    const participant = gameState.combat.participants.find((p) => p.id === player.id);
    if (participant) applyWildShapeParticipantFields(participant, player, monster);
  }
}

// Reprend forme humaine — restaure les PV/CA/nom réels sur le participant de
// combat (si présent) depuis les PV humains jamais touchés jusqu'ici, efface
// wildShapeForm. Utilisé à la fois par la reversion volontaire (action bonus,
// volet 5) et par la reversion forcée à 0 PV bestiaux (volet 4).
function revertWildShape(player, participant) {
  if (participant) {
    participant.hp = player.hp;
    participant.hpMax = player.maxHp;
    participant.ac = computePlayerArmorClass(player);
    participant.name = player.name;
  }
  player.wildShapeForm = null;
}

// Dégâts encaissés en forme bestiale (appelé depuis applyCombatDamage) : les
// PV de la forme absorbent en premier ; à 0, reversion immédiate et
// l'excédent de dégâts s'applique aux PV humains réels (jamais de jet de
// sauvegarde contre la mort déclenché par la forme bestiale elle-même, RAW).
function applyWildShapeDamage(player, participant, amount) {
  const beastHpBefore = participant.hp;
  participant.hp = Math.max(0, participant.hp - amount);
  if (participant.hp > 0) return { wildShapeDamage: true, hp: participant.hp };
  const excess = amount - beastHpBefore;
  revertWildShape(player, participant);
  if (excess > 0) {
    participant.hp = Math.max(0, participant.hp - excess);
    player.hp = participant.hp;
    if (participant.hp === 0) enterDyingState(player);
  }
  return { wildShapeReverted: true, excess, hp: participant.hp };
}

// Démarre un combat à partir de la partie droite de la balise
// [COMBAT DEBUT:id_monstre:quantite,...] (ex: "goblin:2,skeleton:1"). Calcule
// l'initiative en code (1d20 + modificateur de DEX) pour joueurs et monstres,
// jamais par le MJ IA.
function startCombat(rawSpec) {
  const monsters = dnd5eData.get("monsters");
  const entries = String(rawSpec)
    .split(",")
    .map((part) => {
      const [monsterId, qtyStr] = part.split(":").map((s) => s.trim());
      return { monsterId, quantity: Math.max(1, parseInt(qtyStr, 10) || 1) };
    });

  const participants = [];
  let seq = 1;
  for (const { monsterId, quantity } of entries) {
    const monster = monsters[monsterId];
    if (!monster) continue; // id inconnu — entrée ignorée silencieusement, comme pour [OBJET:...]
    for (let i = 1; i <= quantity; i++) {
      participants.push({
        id: `${monsterId}-${seq++}`,
        kind: "monster",
        name: quantity > 1 ? `${monster.name} ${i}` : monster.name,
        monsterId,
        initiative: dnd5eRules.rollInitiative(monster.dexterity),
        hp: monster.hitPoints,
        hpMax: monster.hitPoints,
        ac: monster.armorClass?.[0]?.value ?? 10,
        activeEffects: [], // états/conditions/buffs actifs (phase 16)
      });
    }
  }

  for (const [slug, player] of Object.entries(gameState.players)) {
    if (!player.alive) continue;
    const newParticipant = {
      id: slug,
      kind: "player",
      name: player.name,
      // Alert (talent, phase 20) : ajoute le bonus de maîtrise au jet d'initiative.
      initiative: dnd5eRules.rollInitiative(player.abilityScores?.dex ?? 10, {
        alertBonus: (player.feats || []).includes("alert") ? dnd5eRules.proficiencyBonus(player.level) : 0,
      }),
      hp: player.hp,
      hpMax: player.maxHp,
      ac: computePlayerArmorClass(player),
      activeEffects: [], // états/conditions/buffs actifs (phase 16)
    };
    // Forme sauvage déjà active en entrant en combat (Druide transformé avant
    // la bagarre, docs/adr/classes/druid.md) — stats de la bête dès le départ
    // plutôt que le calcul normal ci-dessus.
    if (player.wildShapeForm) {
      const monster = dnd5eData.get("monsters")[player.wildShapeForm.monsterId];
      applyWildShapeParticipantFields(newParticipant, player, monster);
    }
    participants.push(newParticipant);
  }

  const order = [...participants].sort((a, b) => b.initiative - a.initiative).map((p) => p.id);
  gameState.combat = {
    active: true,
    round: 1,
    participants,
    order,
    currentIndex: 0,
    sneakAttackUsedThisTurn: false,
    savageAttackerUsedThisTour: false,
    bonusActionUsedThisTurn: false, // fondation économie d'action bonus (phase 21)
    uncannyDodgeUsedThisTurn: false, // Esquive expéditive (Voleur, docs/adr/classes/rogue.md) — 1×/round, voir advanceTurn()
    actionSurgeUsedThisTurn: false, // Action Surge (Guerrier, docs/adr/classes/fighter.md chantier 2) — 1×/tour même avec plusieurs charges, voir advanceTurn()
    actionSurgeActive: false, // consulté et remis à false par server.js aux points d'appel d'advanceTurn()
    foeSlayerUsedThisTurn: false, // Foe Slayer (Rôdeur, docs/adr/classes/ranger.md) — 1×/tour, voir advanceTurn()
  };

  // Inspiration supérieure (Barde niveau 20, docs/adr/classes/bard.md
  // chantier G) : régénère 1 charge d'Inspiration bardique si à 0 en entrant
  // en combat — dépend uniquement de la ressource déjà existante, pas de
  // l'ordre d'initiative lui-même.
  for (const player of Object.values(gameState.players)) {
    if (player.classId === "bard" && player.level >= 20 && player.resources?.bardicInspiration?.current === 0) {
      player.resources.bardicInspiration.current = 1;
    }
  }

  // Corps parfait (Perfect Self, Moine niveau 20, docs/adr/classes/monk.md
  // chantier 6) — même registre exact que Superior Inspiration ci-dessus :
  // régénère 4 points de Ki si à 0 en entrant en combat.
  for (const player of Object.values(gameState.players)) {
    if (player.classId === "monk" && player.level >= 20 && player.resources?.ki?.current === 0) {
      player.resources.ki.current = Math.min(4, player.resources.ki.max ?? 4);
    }
  }
}

// Retire tous les effets actifs référencés par la concentration d'un joueur
// (phase 17) de leurs cibles respectives, puis efface l'état de concentration
// lui-même. Utilisé à la fois quand une nouvelle concentration en remplace une
// autre (gm.js#parseTags) et quand un jet de sauvegarde de Constitution
// échoue sur un coup encaissé (applyCombatDamage ci-dessous).
function breakConcentration(caster) {
  if (!caster.concentration) return;
  for (const ref of caster.concentration.effectRefs) {
    const participant = gameState.combat.participants.find((p) => p.id === ref.participantId);
    if (participant) {
      participant.activeEffects = (participant.activeEffects || []).filter((e) => e.id !== ref.effectId);
    }
  }
  caster.concentration = null;
}

// Applique des dégâts à un participant (joueur ou monstre) et répercute le
// changement sur gameState.players pour les participants joueurs (seule
// source persistée/affichée hors du combat). Un joueur déjà à 0 PV (agonisant
// ou stabilisé) qui encaisse un coup échoue un jet de sauvegarde contre la
// mort (2 si le coup est critique) au lieu de redescendre sous 0 — voir
// resolveDeathSave pour l'autre voie d'échec/succès (son propre tour).
function applyCombatDamage(participantId, amount, { critical = false, damageType = null } = {}) {
  const participant = gameState.combat.participants.find((p) => p.id === participantId);
  if (!participant) return null;
  const player = participant.kind === "player" ? gameState.players[participantId] : null;

  // Forme sauvage (Druide, docs/adr/classes/druid.md) : les PV de la forme
  // bestiale absorbent les dégâts en premier, jamais de jet de sauvegarde
  // contre la mort déclenché par la forme elle-même — court-circuite tout le
  // reste (downedHit ci-dessous suppose player.hp/dying à jour, non pertinent
  // tant que la forme bestiale encaisse).
  if (player?.wildShapeForm) return applyWildShapeDamage(player, participant, amount);

  if (player && participant.hp === 0 && (player.dying || player.stable)) {
    if (player.stable) enterDyingState(player); // un coup ramène un joueur stabilisé à l'agonie
    registerDeathSaveFailures(player, critical ? 2 : 1);
    return { downedHit: true, failures: player.deathSaves.failures, dead: !player.alive };
  }

  // Résistance de Rage (Barbare, docs/adr/classes/barbarian.md point 1) —
  // dégâts contondants/perforants/tranchants divisés par deux (arrondi au
  // sol) tant que la rage est active. damageType est transmis à la fois par
  // les attaques directes de monstre (gm.js#resolveMonsterTurn, point 1a) et
  // par les effets de zone ([ZONE:...], gm.js#resolveMonsterAreaSave, point 1b).
  const isRaging = participant.activeEffects?.some((e) => e.id === "raging");
  if (player?.classId === "barbarian" && isRaging && ["bludgeoning", "piercing", "slashing"].includes(damageType)) {
    amount = Math.floor(amount / 2);
  }

  // Résilience infernale (Fiendish Resilience, Occultiste Fiélon niveau 10,
  // docs/adr/classes/warlock.md 2c) — même brique damageType que la
  // Résistance de Rage ci-dessus, un seul type choisi à la fois (changeable
  // hors combat, voir POST /fiendish-resilience). Exception RAW "ignoré par
  // les armes magiques/en argent" non appliquée — ce moteur ne track pas le
  // matériau/la magie d'une arme de monstre, écart assumé comme pour
  // d'autres nuances de matériau déjà ignorées ailleurs.
  if (player?.classId === "warlock" && damageType && player.fiendishResilienceType === damageType) {
    amount = Math.floor(amount / 2);
  }

  // PV temporaires (Occultiste Fiélon, docs/adr/classes/warlock.md 2a) —
  // absorbent les dégâts (déjà ajustés par la résistance ci-dessus) avant les
  // PV réels, jamais restaurés par un repos. `remaining` distinct de `amount`
  // : la DC de rupture de concentration plus bas reste basée sur `amount`
  // (dégâts réellement subis avant absorption par les PV temporaires, RAW),
  // seule la perte de PV réels utilise `remaining`.
  let remaining = amount;
  if (player?.tempHp > 0) {
    const absorbed = Math.min(player.tempHp, remaining);
    player.tempHp -= absorbed;
    remaining -= absorbed;
  }

  // Rage implacable (Barbare niveau 11, docs/adr/classes/barbarian.md point
  // 4) — en tombant à 0 PV en pleine rage, jet de sauvegarde CON DD 10 (+5
  // par utilisation depuis le dernier repos, remis à 10 au repos court ou
  // long, voir server.js#POST /rest) : réussite → 1 PV au lieu de 0.
  // S'accroche AVANT l'agonie existante (enterDyingState plus bas), pas à la
  // place — en ajustant `remaining` plutôt qu'un retour anticipé, le calcul
  // de PV et le jet de rupture de concentration ci-dessous restent inchangés
  // et s'appliquent normalement (RAW : encaisser ce coup reste un coup encaissé).
  let relentlessRageTriggered = false;
  if (remaining >= participant.hp && player?.classId === "barbarian" && player.level >= 11 && isRaging) {
    const dc = 10 + 5 * (player.relentlessRageUsesSinceRest || 0);
    const save = dnd5eRules.resolveSavingThrow({
      modifier: dnd5eRules.abilityModifier(player.abilityScores?.con ?? 10),
      dc,
    });
    if (save.success) {
      player.relentlessRageUsesSinceRest = (player.relentlessRageUsesSinceRest || 0) + 1;
      remaining = participant.hp - 1; // ne réduit qu'à 1 PV, jamais 0
      relentlessRageTriggered = true;
    }
  }

  participant.hp = Math.max(0, participant.hp - remaining);
  if (player) {
    player.hp = participant.hp;
    if (participant.hp === 0) enterDyingState(player);
  }

  // Concentration (phase 17) : un coup encaissé peut la rompre — jet de
  // sauvegarde de Constitution résolu en code, jamais par le MJ. DC = moitié
  // des dégâts encaissés (minimum 10, RAW). Résolu même si le coup rend le
  // joueur inconscient (simplification assumée : pas de rupture automatique
  // sur inconscience indépendamment du jet, non demandée par l'ADR).
  let concentrationCheck = null;
  if (player && player.concentration && amount > 0) {
    const dc = Math.max(10, Math.floor(amount / 2));
    const conMod = dnd5eRules.abilityModifier(player.abilityScores?.con ?? 10);
    const isProficient = dnd5eData.get("classes")[player.classId]?.savingThrows?.some((s) => s.index === "con");
    const modifier = conMod + (isProficient ? dnd5eRules.proficiencyBonus(player.level) : 0);
    const save = dnd5eRules.resolveSavingThrow({ modifier, dc });
    if (!save.success) breakConcentration(player);
    concentrationCheck = { dc, modifier, ...save };
  }

  // amount : montant réellement appliqué aux PV réels (post-résistance ET
  // post-absorption par les PV temporaires) — distinct du paramètre d'entrée
  // du même nom. Les appelants doivent l'utiliser pour la narration plutôt
  // que le montant pré-résistance/pré-absorption qu'ils avaient calculé,
  // sous peine d'un texte incohérent avec les PV restants réellement affichés.
  return { downedHit: false, hp: participant.hp, amount: remaining, relentlessRage: relentlessRageTriggered, concentrationCheck };
}

function getActiveCombatParticipant() {
  if (!gameState.combat.active) return null;
  const id = gameState.combat.order[gameState.combat.currentIndex];
  return gameState.combat.participants.find((p) => p.id === id) || null;
}

// Un participant à 0 PV ne peut pas jouer son tour : un monstre mort est
// définitivement hors combat, un joueur mort de même — mais un joueur stable
// (3 succès aux jets de sauvegarde, voir resolveDeathSave) n'a rien à faire
// non plus tant qu'il n'est pas soigné, son tour est donc aussi sauté. Un
// joueur "agonisant" (dying) reste en revanche actionnable : c'est justement
// son tour qui doit déclencher le jet de sauvegarde contre la mort.
function isParticipantActionable(participant) {
  if (!participant) return false;
  // Un effet actif portant preventsAction (ex. paralyzed, phase 16) empêche
  // de jouer son tour, quel que soit le type de participant.
  if (participant.activeEffects?.some((e) => e.mods?.preventsAction)) return false;
  if (participant.kind === "monster") return participant.hp > 0;
  const player = gameState.players[participant.id];
  if (!player || !player.alive) return false;
  if (player.stable) return false;
  return true;
}

// Décompte la durée des effets actifs (phase 16) d'un participant qui
// redevient actif — un effet à 0 round restant est retiré. Appelé uniquement
// au début du propre tour d'un participant (pas à chaque avancée
// intermédiaire), cohérent avec la façon dont 5E décompte réellement
// ("jusqu'au début de votre prochain tour").
function decrementActiveEffects(participant) {
  if (!participant) return;
  // roundsRemaining === null (Rage persistante, Barbare niveau 15, docs/adr/
  // classes/barbarian.md point 4) : jamais décompté, jamais expiré par ce
  // filtre — même traitement que consumedOnNextAttack ci-dessous, mais pour
  // une raison différente (pas consommé à l'usage, juste sans limite de
  // durée). Sans cette garde, `null - 1` vaudrait -1 en JS et l'effet serait
  // retiré dès le premier décompte — l'inverse de l'effet recherché.
  participant.activeEffects = (participant.activeEffects || [])
    // Un effet consumedOnNextAttack (ex. "caché", phase 21) n'est pas
    // borné dans le temps — il est retiré à l'usage (voir resolvePlayerAttack),
    // pas par décompte de rounds, donc jamais décrémenté ici.
    .map((effect) =>
      effect.mods?.consumedOnNextAttack || effect.roundsRemaining === null
        ? effect
        : { ...effect, roundsRemaining: effect.roundsRemaining - 1 },
    )
    .filter(
      (effect) =>
        effect.mods?.consumedOnNextAttack || effect.roundsRemaining === null || effect.roundsRemaining > 0,
    );
}

// Nettoie player.concentration (phase 17) si tous les effets qu'elle
// référence ont naturellement expiré (roundsRemaining à 0, déjà retirés par
// decrementActiveEffects ci-dessus) — sans quoi player.concentration
// resterait à pointer vers des effectRefs obsolètes. Vérifie tous les joueurs
// à chaque appel (pas seulement le participant qui vient de redevenir actif),
// car les effectRefs d'une même concentration peuvent porter sur plusieurs
// cibles à des cadences de décompte différentes (ex. Bless sur deux alliés
// n'ayant pas leur tour au même rythme).
function clearExpiredConcentrationRefs() {
  for (const player of Object.values(gameState.players)) {
    if (!player.concentration) continue;
    const stillActive = player.concentration.effectRefs.some((ref) => {
      const participant = gameState.combat.participants.find((p) => p.id === ref.participantId);
      return participant?.activeEffects?.some((e) => e.id === ref.effectId);
    });
    if (!stillActive) player.concentration = null;
  }
}

// Passe au participant suivant dans l'ordre d'initiative (boucle et
// incrémente le round en revenant au début de l'ordre), en sautant les
// participants qui ne peuvent pas jouer leur tour (voir isParticipantActionable).
// Si personne n'est actionnable (cas extrême, tout le monde mort/stable), on
// s'arrête après un tour complet plutôt que de boucler indéfiniment.
function advanceTurn() {
  if (!gameState.combat.active || gameState.combat.order.length === 0) return null;
  gameState.combat.sneakAttackUsedThisTurn = false; // une seule fois par tour (RAW)
  gameState.combat.savageAttackerUsedThisTour = false; // Savage Attacker (talent, phase 20), même principe
  gameState.combat.bonusActionUsedThisTurn = false; // fondation économie d'action bonus (phase 21)
  gameState.combat.actionSurgeUsedThisTurn = false; // Action Surge (docs/adr/classes/fighter.md chantier 2) — 1×/tour même avec 2 charges (niveau 17+)
  gameState.combat.foeSlayerUsedThisTurn = false; // Foe Slayer (docs/adr/classes/ranger.md) — 1×/tour
  const steps = gameState.combat.order.length;
  let next = null;
  for (let i = 0; i < steps; i++) {
    gameState.combat.currentIndex += 1;
    if (gameState.combat.currentIndex >= gameState.combat.order.length) {
      gameState.combat.currentIndex = 0;
      gameState.combat.round += 1;
      // Esquive expéditive (Voleur, docs/adr/classes/rogue.md chantier
      // Réactions) : RAW une réaction par ROUND (pas par tour), contrairement
      // à sneakAttackUsedThisTurn ci-dessus — remise à zéro à chaque
      // advanceTurn() permettrait de la réutiliser contre chaque monstre d'un
      // même round s'il y en a plusieurs. Remise à zéro uniquement au passage
      // à un nouveau round.
      gameState.combat.uncannyDodgeUsedThisTurn = false;
    }
    const participant = getActiveCombatParticipant();
    // Décompte appelé sur CHAQUE participant visité, pas seulement le
    // vainqueur final (phase 24) — un participant portant preventsAction
    // (paralysé, étourdi...) est par construction non-actionnable, donc ne
    // peut jamais devenir `next` : s'il n'était décompté qu'en tant que
    // `next`, son effet ne décompterait jamais et resterait bloqué à vie.
    decrementActiveEffects(participant);
    if (isParticipantActionable(participant)) {
      next = participant;
      break;
    }
  }
  if (!next) next = getActiveCombatParticipant();
  clearExpiredConcentrationRefs();
  return next;
}

// --- Mort et agonie (dnd5e) ---------------------------------------------
// Voir CLAUDE.md / demande utilisateur : un monstre à 0 PV est mort et ne
// joue plus jamais son tour (isParticipantActionable ci-dessus). Un joueur à
// 0 PV tombe inconscient et suit le jet de sauvegarde contre la mort D&D 5E :
// à chaque tour, 1d20 — 10+ = succès, <10 = échec, 1 naturel = 2 échecs, 20
// naturel = se relève immédiatement avec 1 PV. 3 échecs = mort, 3 succès =
// stabilisé (inconscient, hors de danger, ne relance plus). Un coup encaissé
// à 0 PV compte comme un échec automatique (2 si critique) au lieu de
// redescendre les PV, déjà planchers à 0 — voir applyCombatDamage.
// Simplification assumée : pas d'avantage aux jets d'attaque contre une
// cible inconsciente, ni de critique automatique au corps-à-corps (règle 5E
// omise pour rester dans le scope de la demande).

function enterDyingState(player) {
  player.dying = true;
  player.stable = false;
  player.deathSaves = { successes: 0, failures: 0 };
}

function clearDeathSaveState(player) {
  player.dying = false;
  player.stable = false;
  player.deathSaves = { successes: 0, failures: 0 };
}

function registerDeathSaveFailures(player, count) {
  player.deathSaves.failures += count;
  if (player.deathSaves.failures >= 3) {
    player.alive = false;
    player.dying = false;
    player.stable = false;
  }
}

// Répercute un PV changé côté joueur (hors dégâts de combat, ex. jet de
// sauvegarde réussi au max) sur son participant de combat, si un combat est en cours.
function syncCombatParticipantHp(playerId, hp) {
  if (!gameState.combat.active) return;
  const participant = gameState.combat.participants.find((p) => p.id === playerId);
  if (participant) participant.hp = hp;
}

// Applique un soin à un joueur : plafonne au PV max, lève un éventuel état
// d'agonie/stabilisation et répercute le changement sur le participant de
// combat actif. Utilitaire partagé entre l'Apposition des mains (phase 14) et
// les soins de sort (phase 15) — un seul point de vérité pour ces trois effets.
function applyHeal(target, amount) {
  target.hp = Math.min(target.maxHp, target.hp + amount);
  if (target.dying || target.stable) clearDeathSaveState(target);
  syncCombatParticipantHp(target.id, target.hp);
}

// Construit les champs alive/deathState à passer à db.upsertCampaignCharacter
// (voir game-state.js#loadCampaign pour la lecture symétrique) — factorisé
// car appelé aux trois points d'écriture de campaign_characters (checkLevelUp
// ci-dessus, POST /level-up et performAutosave dans server.js).
function campaignDeathFields(player) {
  return {
    alive: player.alive,
    deathState: { dying: !!player.dying, stable: !!player.stable, deathSaves: player.deathSaves || { successes: 0, failures: 0 } },
  };
}

// Résout un jet de sauvegarde contre la mort pour un joueur agonisant
// (gameState.players[playerId].dying === true), appelé depuis /roll côté
// serveur avec la valeur du d20 lancé par le joueur — jamais arbitré par le
// MJ IA. Renvoie null si le joueur n'est pas (ou plus) en train d'agoniser.
function resolveDeathSave(playerId, rollValue) {
  const player = gameState.players[playerId];
  if (!player || !player.dying) return null;

  if (rollValue === 20) {
    player.hp = 1;
    player.dying = false;
    player.stable = false;
    player.deathSaves = { successes: 0, failures: 0 };
    syncCombatParticipantHp(playerId, 1);
    return { outcome: "revive" };
  }

  if (rollValue < 10) {
    registerDeathSaveFailures(player, rollValue === 1 ? 2 : 1);
  } else {
    player.deathSaves.successes += 1;
  }

  if (!player.alive) return { outcome: "death" };
  if (player.deathSaves.successes >= 3) {
    player.dying = false;
    player.stable = true;
    return { outcome: "stabilized" };
  }
  return {
    outcome: rollValue < 10 ? "failure" : "success",
    successes: player.deathSaves.successes,
    failures: player.deathSaves.failures,
  };
}

// Termine le combat : répartit l'XP des monstres vaincus entre les joueurs
// survivants (comptabilisée immédiatement), réinitialise gameState.combat,
// PUIS seulement propose la montée de niveau — jamais en plein round (voir
// l'articulation avec la phase 3 dans 04-phase-4-combat.md).
function endCombat() {
  if (!gameState.combat.active) return;
  const monsters = dnd5eData.get("monsters");
  const defeatedMonsters = gameState.combat.participants.filter((p) => p.kind === "monster" && p.hp <= 0);
  const defeatedXp = defeatedMonsters.reduce((sum, p) => sum + (monsters[p.monsterId]?.xp || 0), 0);
  const survivingPlayerSlugs = gameState.combat.participants
    .filter((p) => p.kind === "player" && p.hp > 0)
    .map((p) => p.id);

  // Un joueur encore agonisant (jets de sauvegarde contre la mort non
  // résolus) quand le combat se termine narrativement se stabilise
  // automatiquement — plus aucun tour de combat n'existera ensuite pour
  // relancer ses jets (voir promptDeathSaveIfNeeded côté serveur), il
  // resterait sinon bloqué indéfiniment hors de /action. Simplification
  // assumée : pas de RAW D&D pour ce cas précis, mais évite un blocage.
  for (const player of Object.values(gameState.players)) {
    if (player.dying) {
      player.dying = false;
      player.stable = true;
    }
  }

  if (defeatedXp > 0 && survivingPlayerSlugs.length > 0 && gameState.systemId === "dnd5e") {
    const share = Math.floor(defeatedXp / survivingPlayerSlugs.length);
    for (const slug of survivingPlayerSlugs) {
      if (gameState.players[slug]) gameState.players[slug].xp = (gameState.players[slug].xp || 0) + share;
    }
  }

  // Butin de combat (phase 29) — un tirage de table de loot par monstre
  // vaincu porteur d'une table (monster-loot.json), agrégé puis réparti
  // entre survivants : or scindé également (répartition en pièces, même
  // logique que le partage d'XP ci-dessus), objets distribués en alternance
  // (round-robin) sur l'ordre des survivants. gameState.lastCombatLoot reste
  // null si rien n'a été trouvé ou hors combat structuré dnd5e — consommé par
  // server.js pour diffuser l'événement SSE "combat_loot".
  gameState.lastCombatLoot = null;
  if (survivingPlayerSlugs.length > 0 && gameState.systemId === "dnd5e") {
    let totalGoldGp = 0;
    const lootedItems = [];
    for (const m of defeatedMonsters) {
      const tableId = dnd5eLootEngine.lootTableIdForMonster(m.monsterId);
      if (!tableId) continue;
      const loot = dnd5eLootEngine.rollLootTable(tableId);
      totalGoldGp += loot.goldGp;
      lootedItems.push(...loot.items);
    }

    if (totalGoldGp > 0 || lootedItems.length > 0) {
      const perPlayerGoldCp = Math.floor((totalGoldGp * 100) / survivingPlayerSlugs.length);
      if (perPlayerGoldCp > 0) {
        for (const slug of survivingPlayerSlugs) {
          const player = gameState.players[slug];
          if (player) setWalletValueCp(player, walletValueCp(player) + perPlayerGoldCp);
        }
      }
      const itemCatalog = dnd5eSystem.getItems();
      const itemGrants = [];
      lootedItems.forEach((loot, i) => {
        const slug = survivingPlayerSlugs[i % survivingPlayerSlugs.length];
        const player = gameState.players[slug];
        const catalogItem = itemCatalog[loot.itemId];
        if (!player || !catalogItem) return; // id inconnu — objet ignoré silencieusement, comme [OBJET:...]
        grantItem(player, catalogItem, loot.quantity);
        itemGrants.push({ itemId: loot.itemId, quantity: loot.quantity, playerId: slug });
      });
      gameState.lastCombatLoot = {
        totalGoldGp,
        perPlayerGoldCp,
        // Qui a reçu de l'or, pour que server.js sache à qui diffuser un
        // inventory_update (perPlayerGoldCp peut être 0 si le partage
        // arrondi tombe à zéro alors que des objets ont quand même été trouvés).
        goldRecipients: perPlayerGoldCp > 0 ? [...survivingPlayerSlugs] : [],
        items: itemGrants,
      };
    }
  }

  gameState.combat = freshCombat();

  for (const slug of survivingPlayerSlugs) {
    checkLevelUp(slug);
  }
}

// Troisième voie d'initialisation de gameState, aux côtés de setupPlayers()
// (nouvelle partie légère) et restoreState() (restauration de secours) :
// reprise d'une campagne dnd5e persistée en base.
// mjProviderId: "anthropic" (défaut) ou "ollama" — voir mj-providers/,
// assigné explicitement ici (jamais laissé au défaut implicite de freshState()).
// devMode: mode développeur (panneau de log technique), même principe.
function loadCampaign(campaignId, mjProviderId = "anthropic", devMode = false) {
  const campaignRow = db.getCampaign(campaignId);
  if (!campaignRow) {
    throw new Error(`Campagne introuvable en base : "${campaignId}"`);
  }
  const characterRows = db.listCampaignCharacters(campaignId);
  if (characterRows.length === 0) {
    throw new Error(`Aucun personnage enregistré pour la campagne "${campaignId}".`);
  }

  // Contenu narratif toujours relu depuis le fichier, jamais dupliqué en base.
  const campaignFilePath = path.join(__dirname, "campaigns", `${campaignId}.js`);
  let campaignFile;
  try {
    delete require.cache[require.resolve(campaignFilePath)];
    campaignFile = require(campaignFilePath);
  } catch (err) {
    throw new Error(`Fichier de campagne introuvable ou invalide : ${campaignFilePath} (${err.message})`);
  }

  const next = freshState();
  next.configured = true;
  next.started = false; // comme restoreState() : maybeStartGame() gère la reconnexion
  next.systemId = "dnd5e";
  next.campaignId = campaignId;
  next.mjProviderId = mjProviderId;
  next.devMode = devMode;
  next.objective = campaignFile.objective || "";
  next.scenario = {
    title: campaignFile.title,
    intro: campaignFile.intro,
    synopsis: campaignFile.synopsis,
    objective: campaignFile.objective,
    gmPrompt: campaignFile.gmPrompt,
    // Scénarios enrichis (voir docs/plans/scenarios-enrichis-scenes-pnj.md) —
    // additifs et optionnels, undefined si le fichier de campagne ne les
    // déclare pas encore (buildDnd5eSystemStableBlock garde alors son
    // comportement actuel d'injection brute de gmPrompt).
    tone: campaignFile.tone,
    context: campaignFile.context,
    limits: campaignFile.limits,
    pnj: campaignFile.pnj,
    scenes: campaignFile.scenes,
    endings: campaignFile.endings,
  };

  // Progression du réseau de scènes/PNJ (scénarios enrichis) — réhydratée
  // depuis l'état persisté si une session précédente a déjà avancé dans le
  // scénario, sinon initialisée à la première scène déclarée. Toujours
  // no-op (currentSceneId: null) tant que campaignFile.scenes est absent.
  next.scenarioProgress = db.getCampaignStoryState(campaignId) || buildInitialScenarioProgress(campaignFile);

  // Marchands PNJ (phase 28, chantier marchand) — stock déclaré dans le
  // fichier de campagne (campaignFile.merchants, écrit à la main comme
  // pregens/pnj), quantités restantes écrasées par l'état persisté
  // (db.getMerchantsState) pour qu'un stock déjà entamé survive à une
  // reprise de campagne. Un marchand/objet absent de l'état persisté garde
  // sa quantité déclarée (jamais encore vendu). Chaque marchand doit
  // référencer un pnjId valide (scénarios enrichis, voir plus haut) — un
  // pnjId inconnu exclut le marchand entièrement (validMerchantEntries).
  const merchantsState = db.getMerchantsState(campaignId);
  next.merchants = {};
  for (const merchant of validMerchantEntries(campaignFile.merchants, campaignFile.pnj)) {
    const soldQuantities = merchantsState[merchant.id] || {};
    next.merchants[merchant.id] = {
      name: campaignFile.pnj?.[merchant.pnjId]?.name || merchant.name,
      pnjId: merchant.pnjId,
      stock: (merchant.stock || []).map((entry) => ({
        itemId: entry.itemId,
        price: entry.price,
        quantity: entry.quantity == null ? null : (soldQuantities[entry.itemId] ?? entry.quantity),
      })),
    };
  }

  characterRows.forEach((row, index) => {
    // row.player_slug est un slug du nom ("grondin"), pas l'id du pregen dans
    // le fichier de campagne ("fighter-test") — voir POST /admin/campaigns
    // dans server.js, qui slugifie pregen.name pour obtenir playerSlug. Le nom
    // est donc la seule clé commune fiable entre les deux pour retrouver le
    // pregen d'origine (abilityScores/personalQuest, non persistés en base).
    const pregen = (campaignFile.pregens || []).find((pg) => pg.name === row.name);
    next.players[row.player_slug] = {
      id: row.player_slug,
      campaignCharacterId: row.id,
      name: row.name,
      classId: row.class,
      level: row.level,
      xp: row.xp,
      hp: row.hp_current,
      maxHp: row.hp_max,
      // `alive` est persisté explicitement (colonne dédiée) depuis l'ajout du
      // jet de sauvegarde contre la mort — un joueur à 0 PV peut être
      // agonisant ou stabilisé sans être mort. Repli sur l'ancienne déduction
      // hp>0 pour des lignes créées avant cette colonne (row.alive absent).
      alive: row.alive !== undefined && row.alive !== null ? !!row.alive : row.hp_current > 0,
      dying: !!row.deathState?.dying,
      stable: !!row.deathState?.stable,
      deathSaves: row.deathState?.deathSaves || { successes: 0, failures: 0 },
      inventory: row.inventory,
      inventorySeq: seqFromInventory(row.inventory),
      knownSpells: row.knownSpells,
      resources: row.resources || {},
      subclass: row.subclass || null,
      // Persisté dans campaign_characters (ability_scores) — repli sur le
      // pregen du fichier de campagne seulement pour les lignes créées avant
      // l'ajout de cette colonne. Peut changer après coup depuis la phase 10
      // (choix d'amélioration de caractéristiques à la montée de niveau).
      abilityScores: row.abilityScores || pregen?.abilityScores || null,
      feats: row.feats || [],
      invocations: row.invocations || [],
      personalQuest: pregen?.personalQuest || null,
      personalQuestStatus: row.personal_quest_status,
      source: row.source,
      color: PLAYER_COLORS[index % PLAYER_COLORS.length],
      concentration: null, // état éphémère de combat (phase 17) — jamais persisté en base
      wildShapeForm: null, // Forme sauvage (Druide, docs/adr/classes/druid.md) — état éphémère, même registre que concentration
      tempHp: 0, // PV temporaires (Occultiste Fiélon, docs/adr/classes/warlock.md 2a) — état éphémère, même registre que concentration/wildShapeForm
      portraitUrl: row.portraitUrl || null,
      // Explorateur-né (Natural Explorer, Rôdeur, docs/adr/classes/ranger.md) :
      // Expertise porte RAW sur une compétence déjà MAÎTRISÉE — un Rôdeur qui
      // n'aurait pas choisi Survie parmi ses 3 compétences de classe à la
      // création n'aurait sinon aucun bonus malgré l'entrée dans expertiseSkills
      // ci-dessous (resolveSkillCheck exige proficient ET hasExpertise pour le
      // double bonus). Garantie ici, comme expertiseSkills, à la LECTURE.
      skillProficiencies:
        row.class === "ranger" && !(row.skillProficiencies || []).includes("survival")
          ? [...(row.skillProficiencies || []), "survival"]
          : row.skillProficiencies || [],
      // Sorts préparés (Clerc/Druide/Paladin/Magicien) — distinct de
      // knownSpells (sorts connus/grimoire), voir docs/adr/classes/wizard.md
      // chantier 1.
      preparedSpells: row.preparedSpells || [],
      // Expertise (Voleur/Barde) — voir docs/adr/classes/rogue.md. Explorateur-né
      // (Natural Explorer, Rôdeur, docs/adr/classes/ranger.md) : simplification
      // assumée en Expertise Survie permanente et automatique dès le niveau 1
      // (pas un choix, contrairement à l'Expertise Voleur/Barde) — appliquée ici
      // à la LECTURE plutôt qu'à chaque point de création (pregen/import/
      // créateur), pour garantir sa présence quel que soit le chemin emprunté.
      expertiseSkills:
        row.class === "ranger" && !(row.expertiseSkills || []).includes("survival")
          ? [...(row.expertiseSkills || []), "survival"]
          : row.expertiseSkills || [],
      // Réactions activées (Voleur — Esquive expéditive) — voir
      // docs/adr/classes/rogue.md chantier "Réactions".
      reactionsEnabled: row.reactionsEnabled || [],
      // Ennemi juré (Rôdeur) — voir docs/adr/classes/ranger.md.
      favoredEnemies: row.favoredEnemies || pregen?.favoredEnemies || [],
      // Slippery Mind (Voleur niveau 15, docs/adr/classes/rogue.md) —
      // maîtrise SAG automatique, garantie ici comme filet pour un pregen/
      // import démarrant déjà au niveau 15+ (POST /level-up couvre le cas
      // normal d'une montée de niveau franchissant ce palier en jeu).
      bonusSavingThrowProficiencies:
        row.class === "rogue" && row.level >= 15 && !(row.bonusSavingThrowProficiencies || []).includes("wis")
          ? [...(row.bonusSavingThrowProficiencies || []), "wis"]
          : row.bonusSavingThrowProficiencies || [],
      // Métamagie connue (Ensorceleur) — voir docs/adr/classes/sorcerer.md.
      knownMetamagic: row.knownMetamagic || pregen?.knownMetamagic || [],
      // Résilience infernale (Occultiste Fiélon) — voir docs/adr/classes/warlock.md 2c.
      fiendishResilienceType: row.fiendishResilienceType || pregen?.fiendishResilienceType || null,
      // Spell Mastery / Signature Spell (Magicien niveau 18/20) — voir
      // docs/adr/classes/wizard.md chantiers 3/4.
      spellMastery: row.spellMastery || pregen?.spellMastery || null,
      signatureSpells: row.signatureSpells || pregen?.signatureSpells || [],
    };
    if (row.pendingLevelUp) {
      next.pendingLevelUp[row.player_slug] = row.pendingLevelUp;
    }
  });

  Object.keys(gameState).forEach((key) => delete gameState[key]);
  Object.assign(gameState, next);

  // Couvre le cas où de l'XP a été accordée juste avant un crash, sans que le
  // seuil ait encore été détecté.
  for (const playerSlug of Object.keys(gameState.players)) {
    if (!gameState.pendingLevelUp[playerSlug]) checkLevelUp(playerSlug);
  }

  db.touchCampaign(campaignId);
  return gameState;
}

module.exports = {
  gameState,
  resetState,
  clearState,
  setupPlayers,
  restoreState,
  saveState,
  loadState,
  PLAYER_COLORS,
  buildStartingInventory,
  nextInstanceId,
  walletValueCp,
  setWalletValueCp,
  grantItem,
  loadCampaign,
  checkLevelUp,
  isInCombat,
  startCombat,
  endCombat,
  advanceTurn,
  applyCombatDamage,
  getActiveCombatParticipant,
  computePlayerArmorClass,
  getEquippedWeapon,
  getOffhandWeapon,
  enterDyingState,
  clearDeathSaveState,
  syncCombatParticipantHp,
  applyHeal,
  resolveDeathSave,
  campaignDeathFields,
  breakConcentration,
  activateWildShape,
  revertWildShape,
};

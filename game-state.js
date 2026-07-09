// État du jeu en mémoire RAM.
// Stubs de persistance prêts pour MongoDB / fichier JSON ultérieurement.

const { SCENARIOS, CLASSES } = require("./scenario");

// Palette de couleurs assignées aux joueurs dans l'ordre de création.
const PLAYER_COLORS = ["#b94a3a", "#4a6db9", "#4ab94a", "#c8a020", "#9b4ab9", "#4ab9b9"];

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

// Réinitialise la partie en conservant la configuration des joueurs.
function resetState() {
  const next = freshState();
  next.configured = gameState.configured;
  // Cloner les joueurs et remettre PV + alive à leur valeur initiale.
  next.players = structuredClone(gameState.players);
  for (const p of Object.values(next.players)) {
    p.hp = p.maxHp;
    p.alive = true;
    // Remettre l'inventaire au kit de départ de la classe (le butin ramassé
    // en jeu ne doit pas survivre à un reset).
    const kit = CLASSES[p.classId]?.startingKit || [];
    const { inventory, inventorySeq } = buildStartingInventory(kit);
    p.inventory = inventory;
    p.inventorySeq = inventorySeq;
  }
  Object.keys(gameState).forEach((key) => delete gameState[key]);
  Object.assign(gameState, next);
}

// Configure les joueurs et le scénario pour une nouvelle partie.
// configs: [{ id, name, character, emoji, hp, maxHp, stats, color, flaw, classId }]
// scenario: objet scénario issu de SCENARIOS
function setupPlayers(configs, scenario) {
  const next = freshState();
  next.configured = true;
  next.scenario = scenario;
  next.objective = scenario.objective;
  for (const c of configs) {
    const kit = CLASSES[c.classId]?.startingKit || [];
    const { inventory, inventorySeq } = buildStartingInventory(kit);
    next.players[c.id] = { ...c, alive: true, inventory, inventorySeq };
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

module.exports = {
  gameState,
  resetState,
  setupPlayers,
  restoreState,
  saveState,
  loadState,
  PLAYER_COLORS,
  buildStartingInventory,
  nextInstanceId,
};

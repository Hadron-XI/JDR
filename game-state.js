// État du jeu en mémoire RAM.
// Stubs de persistance prêts pour MongoDB / fichier JSON ultérieurement.

const { SCENARIOS } = require("./scenario");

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
    lastEvent: null,
  };
}

const gameState = freshState();

// Réinitialise la partie en conservant la configuration des joueurs.
function resetState() {
  const next = freshState();
  next.configured = gameState.configured;
  // Cloner les joueurs et remettre PV + alive à leur valeur initiale.
  next.players = structuredClone(gameState.players);
  for (const p of Object.values(next.players)) {
    p.hp = p.maxHp;
    p.alive = true;
  }
  Object.keys(gameState).forEach((key) => delete gameState[key]);
  Object.assign(gameState, next);
}

// Configure les joueurs et le scénario pour une nouvelle partie.
// configs: [{ id, name, character, emoji, hp, maxHp, stats, color, flaw }]
// scenario: objet scénario issu de SCENARIOS
function setupPlayers(configs, scenario) {
  const next = freshState();
  next.configured = true;
  next.scenario = scenario;
  next.objective = scenario.objective;
  for (const c of configs) {
    next.players[c.id] = { ...c, alive: true };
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

module.exports = { gameState, resetState, setupPlayers, restoreState, saveState, loadState, PLAYER_COLORS };

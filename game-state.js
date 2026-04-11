// État du jeu en mémoire RAM.
// Stubs de persistance prêts pour MongoDB / fichier JSON ultérieurement.

const { SCENARIO, CHARACTERS } = require("./scenario");

function freshState() {
  return {
    started: false,
    finished: false,
    objective: SCENARIO.objective,
    players: structuredClone(CHARACTERS),
    history: [], // [{role, content}] — contexte complet pour Claude
    pendingRollFor: null, // { player, action } si le MJ a demandé un jet
    lastEvent: null,
  };
}

const gameState = freshState();

function resetState() {
  const next = freshState();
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

module.exports = { gameState, resetState, saveState, loadState };

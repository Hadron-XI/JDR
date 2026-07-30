// Résolution du fournisseur MJ actif (Claude ou Ollama) à partir de
// gameState.mjProviderId — voir docs/plans/integration-mj-local-ollama.md.
// Même pattern que systems/leger + systems/dnd5e (chaque module exporte
// {id, label, ...}), consommé par GET /api/mj-providers (server.js) comme
// GET /api/systems consomme systems/*.

const anthropicProvider = require("./anthropic");
const ollamaProvider = require("./ollama");

const PROVIDERS = [anthropicProvider, ollamaProvider];
const BY_ID = Object.fromEntries(PROVIDERS.map((p) => [p.id, p]));

function getProvider(id) {
  const provider = BY_ID[id];
  if (!provider) throw new Error(`Fournisseur MJ inconnu : "${id}"`);
  return provider;
}

function listProviders() {
  return PROVIDERS.map((p) => ({ id: p.id, label: p.label }));
}

module.exports = { getProvider, listProviders, anthropic: anthropicProvider };

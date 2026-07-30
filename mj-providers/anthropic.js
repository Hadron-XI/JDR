// Fournisseur MJ "Claude" — SDK Anthropic officiel. Voir
// docs/plans/integration-mj-local-ollama.md pour le contrat commun complete().

const Anthropic = require("@anthropic-ai/sdk");

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// Modèle Claude — Sonnet 4.6 : bon compromis vitesse/qualité pour du narratif court.
const MODEL = "claude-sonnet-4-6";
const REQUEST_TIMEOUT_MS = 30_000;

function callWithTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("Timeout API Claude")), ms)),
  ]);
}

// Traduit systemBlocks ({text, cache}[]) en blocs `system` du SDK Anthropic —
// seul ce fournisseur exploite réellement cache_control (voir ollama.js, qui
// les concatène en une seule string sans notion de cache).
function toAnthropicSystem(systemBlocks) {
  if (!systemBlocks || systemBlocks.length === 0) return undefined;
  return systemBlocks.map((block) => ({
    type: "text",
    text: block.text,
    ...(block.cache ? { cache_control: { type: "ephemeral" } } : {}),
  }));
}

async function complete({ systemBlocks, messages, maxTokens }) {
  // cache_control sur le dernier message : met en cache le préfixe
  // (system + historique) pour le tour suivant, voir CLAUDE.md "Coût token
  // du MJ IA" — responsabilité interne de ce fournisseur, gm.js ne s'en
  // préoccupe plus.
  const anthropicMessages = messages.map((m, i) =>
    i === messages.length - 1
      ? { role: m.role, content: [{ type: "text", text: m.content, cache_control: { type: "ephemeral" } }] }
      : { role: m.role, content: m.content },
  );

  const response = await callWithTimeout(
    anthropic.messages.create({
      model: MODEL,
      max_tokens: maxTokens,
      ...(systemBlocks && systemBlocks.length > 0 ? { system: toAnthropicSystem(systemBlocks) } : {}),
      messages: anthropicMessages,
    }),
    REQUEST_TIMEOUT_MS,
  );

  const u = response.usage || {};
  return {
    text: response.content[0].text,
    usage: {
      cacheReadTokens: u.cache_read_input_tokens ?? null,
      cacheWriteTokens: u.cache_creation_input_tokens ?? null,
      fullPriceTokens: u.input_tokens ?? null,
      promptTokens: null,
      responseTokens: u.output_tokens ?? null,
      durationMs: null,
    },
  };
}

module.exports = { id: "anthropic", label: "Claude (API, cloud)", complete };

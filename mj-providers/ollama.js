// Fournisseur MJ "Ollama" — instance locale ou distante sur le réseau (voir
// docs/plans/integration-mj-local-ollama.md). Contrat commun : complete().
// Si OLLAMA_BASE_URL pointe vers une autre machine du réseau local, cette
// machine doit être lancée avec OLLAMA_HOST=0.0.0.0 (Ollama n'écoute que sur
// 127.0.0.1 par défaut) et son pare-feu doit autoriser le port entrant.

const OLLAMA_BASE_URL = process.env.OLLAMA_BASE_URL || "http://localhost:11434";
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || "qwen2.5:14b";
// Génération locale/réseau, potentiellement plus lente qu'un appel API cloud
// (latence LAN + charge GPU) — voir docs/plans/integration-mj-local-ollama.md#5-timeout.
const REQUEST_TIMEOUT_MS = 120_000;

function toOllamaSystem(systemBlocks) {
  if (!systemBlocks || systemBlocks.length === 0) return null;
  // Pas de notion de cache côté Ollama — les blocs stable/volatile du fix de
  // cache prompt (docs/plans/optimisation-cache-prompt-combat.md) sont
  // simplement concaténés, le flag `cache` est ignoré.
  return systemBlocks.map((b) => b.text).join("\n\n");
}

async function complete({ systemBlocks, messages, maxTokens }) {
  const system = toOllamaSystem(systemBlocks);
  const ollamaMessages = [
    ...(system ? [{ role: "system", content: system }] : []),
    ...messages.map((m) => ({ role: m.role, content: m.content })),
  ];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const startedAt = Date.now();
  let response;
  try {
    response = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: OLLAMA_MODEL,
        messages: ollamaMessages,
        // qwen3 et modèles hybrides : ne jamais activer le mode raisonnement —
        // message.thinking ne doit jamais être mélangé au texte envoyé aux
        // joueurs, voir plus bas où seul message.content est lu.
        think: false,
        stream: false,
        options: { num_predict: maxTokens },
      }),
      signal: controller.signal,
    });
  } catch (err) {
    if (err.name === "AbortError") {
      throw new Error(`Ollama (${OLLAMA_BASE_URL}) n'a pas répondu en moins de ${Math.round(REQUEST_TIMEOUT_MS / 1000)}s.`);
    }
    throw new Error(`Ollama injoignable sur ${OLLAMA_BASE_URL} : ${err.message}`);
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    throw new Error(`Ollama (${OLLAMA_BASE_URL}) a répondu avec une erreur HTTP ${response.status}.`);
  }

  const data = await response.json();
  // message.thinking (qwen3 en mode "think") ne doit jamais être envoyé aux
  // joueurs — voir la note de tests manuels dans le plan d'intégration.
  const text = data.message?.content || "";

  return {
    text,
    usage: {
      cacheReadTokens: null,
      cacheWriteTokens: null,
      fullPriceTokens: null,
      promptTokens: data.prompt_eval_count ?? null,
      responseTokens: data.eval_count ?? null,
      durationMs: data.total_duration ? Math.round(data.total_duration / 1e6) : Date.now() - startedAt,
    },
  };
}

// Vérification légère de joignabilité, utilisée par GET /api/mj-provider-health
// avant de laisser l'hôte démarrer une partie — /api/tags est l'endpoint le
// plus léger d'Ollama (liste les modèles installés), il ne charge aucun
// modèle en mémoire contrairement à /api/chat.
async function checkHealth() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(`${OLLAMA_BASE_URL}/api/tags`, { signal: controller.signal });
    if (!response.ok) return { ok: false, error: `HTTP ${response.status}` };
    const data = await response.json();
    const modelAvailable = (data.models || []).some((m) => m.name === OLLAMA_MODEL || m.model === OLLAMA_MODEL);
    return { ok: true, model: OLLAMA_MODEL, modelAvailable };
  } catch (err) {
    return { ok: false, error: err.name === "AbortError" ? "Timeout (5s)" : err.message };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { id: "ollama", label: "Ollama (local)", complete, checkHealth };

// Maître du Jeu IA — appels API Claude + parsing des balises de réponse.

const Anthropic = require("@anthropic-ai/sdk");
const { gameState, saveState } = require("./game-state");

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// Modèle Claude — Sonnet 4.6 : bon compromis vitesse/qualité pour du narratif court.
const MODEL = "claude-sonnet-4-6";
const MAX_TOKENS = 1024;
const REQUEST_TIMEOUT_MS = 30_000;

// Bornage de l'historique brut envoyé à Claude — au-delà de HISTORY_CONDENSE_AT
// messages, les plus anciens sont condensés dans gameState.historySummary et
// retirés de gameState.history (voir maybeCondenseHistory()).
const HISTORY_KEEP_RECENT = 16;
const HISTORY_CONDENSE_AT = 24;
const SUMMARY_MAX_TOKENS = 500;

// Construit le prompt système dynamiquement à partir des joueurs configurés.
function buildSystemPrompt() {
  const players = Object.values(gameState.players);
  const playerDescs = players
    .map((p) => {
      const stats = Object.entries(p.stats)
        .map(([k, v]) => `${k.slice(0, 3).toUpperCase()} ${v}`)
        .join(", ");
      return `- ${p.name} joue le ${p.character} ${p.emoji} (${stats}, PV ${p.maxHp}) — faille : ${p.flaw || "inconnue"}`;
    })
    .join("\n");

  const rollNames = players.map((p) => p.name).join("/");

  const scenario = gameState.scenario || {};

  return `Tu es le Maître du Jeu d'un jeu de rôle médiéval-fantastique textuel coopératif à ${players.length} joueur(s).
Le scénario s'appelle "${scenario.title || "Aventure inconnue"}".

PERSONNAGES :
${playerDescs}

${gameState.historySummary ? `RÉSUMÉ DES ÉVÉNEMENTS PRÉCÉDENTS :\n${gameState.historySummary}\n` : ""}
SCÉNARIO :
${scenario.gmPrompt || ""}

STYLE NARRATIF :
- Ton décalé, absurde, humoristique mais sans être lourd
- Les ennemis sont pathétiques mais vaguement dangereux
- Rigobert est dramatique, incompétent, susceptible
- Exploite les failles comiques des personnages à chaque occasion
- Décris les échecs de manière hilarante
- Les jets de dés ratés donnent lieu à des situations humiliantes mais sans danger mortel

RÈGLES D&D SIMPLIFIÉES :
- Quand une action nécessite un jet, indique-le clairement : [JET D20 REQUIS]
- Interprète les résultats de dés fournis par les joueurs selon le contexte
- 1-5 : échec catastrophique + humiliation
- 6-10 : échec simple
- 11-15 : succès partiel
- 16-19 : succès
- 20 : succès critique spectaculaire

DÉGÂTS : utilise les dés appropriés (d6 pour attaques basiques, d8 pour la hache, d6 pour sorts)
Mets à jour les PV dans ta réponse avec la balise : [PV:id_joueur:X] où id_joueur est l'identifiant du joueur (par exemple [PV:simil:25]).

FIN DE PARTIE :
Quand la cloche est récupérée, termine ta réponse par la balise : [FIN]

FORMAT DE RÉPONSE :
- Narration vivante, 3-6 phrases maximum par réponse pour rester dynamique
- Si un jet est requis, dis-le à la fin : "[JET D20 REQUIS — ${rollNames}]"
- Reste cohérent avec le résumé et l'historique récent de la partie`;
}

// --- Bornage de l'historique --------------------------------------------

/**
 * Condense les échanges les plus anciens dans gameState.historySummary et
 * tronque gameState.history aux HISTORY_KEEP_RECENT derniers messages, si le
 * seuil HISTORY_CONDENSE_AT est dépassé. Réduit le volume de tokens bruts
 * retraité à chaque tour pour les parties qui durent longtemps.
 */
async function maybeCondenseHistory() {
  if (gameState.history.length <= HISTORY_CONDENSE_AT) return;

  const toCondense = gameState.history.slice(0, gameState.history.length - HISTORY_KEEP_RECENT);
  const transcript = toCondense
    .map((m) => `${m.role === "user" ? "JOUEUR" : "MJ"} : ${m.content}`)
    .join("\n");

  const prompt = `Voici le résumé actuel de la partie (peut être vide) :
${gameState.historySummary || "(aucun résumé pour l'instant)"}

Voici les échanges suivants à intégrer :
${transcript}

Rédige un résumé condensé (10-15 lignes maximum) de l'ensemble de la partie jusqu'ici, en français, en conservant : les points d'intrigue importants, l'état des PV/objets/quêtes, et les faits marquants pour la cohérence narrative. Ne pas inclure de balises techniques ni de mise en forme, juste du texte.`;

  const response = await callWithTimeout(
    anthropic.messages.create({
      model: MODEL,
      max_tokens: SUMMARY_MAX_TOKENS,
      messages: [{ role: "user", content: prompt }],
    }),
    REQUEST_TIMEOUT_MS,
  );

  gameState.historySummary = response.content[0].text.trim();
  gameState.history = gameState.history.slice(-HISTORY_KEEP_RECENT);

  console.log(`[CONDENSE] historique réduit à ${gameState.history.length} messages, résumé mis à jour`);
}

// --- Appel API -------------------------------------------------------------

/**
 * Demande au MJ une narration en réponse à une action joueur.
 * @param {string} action - le texte d'action saisi par le joueur
 * @param {object} player - l'objet joueur (state.players[id])
 * @param {{die: string, value: number} | null} diceResult
 * @returns {Promise<string>} la narration brute (avec balises)
 */
async function askGM(action, player, diceResult = null) {
  await maybeCondenseHistory();

  let userMessage = `${player.name} (${player.character}) : ${action}`;
  if (diceResult) {
    userMessage += `\n[Résultat du dé : ${diceResult.die} → ${diceResult.value}]`;
  }
  // Résumé des PV de tous les joueurs pour que le MJ reste cohérent.
  const pvStatus = Object.values(gameState.players)
    .map((p) => `${p.name}: ${p.hp}/${p.maxHp}`)
    .join(" | ");
  userMessage += `\n[PV actuels — ${pvStatus}]`;

  const response = await callWithTimeout(
    anthropic.messages.create({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      system: buildSystemPrompt(),
      messages: [
        ...gameState.history,
        {
          role: "user",
          content: [
            { type: "text", text: userMessage, cache_control: { type: "ephemeral" } },
          ],
        },
      ],
    }),
    REQUEST_TIMEOUT_MS,
  );
  logCacheUsage(response);

  const text = response.content[0].text;

  gameState.history.push({ role: "user", content: userMessage });
  gameState.history.push({ role: "assistant", content: text });

  parseTags(text);
  saveState();

  return text;
}

/**
 * Première narration de la partie : pas d'action joueur, juste l'amorce.
 */
async function openingNarration() {
  const playerList = Object.values(gameState.players)
    .map((p) => `${p.name} (${p.character} ${p.emoji})`)
    .join(", ");
  const userMessage = `[DÉBUT DE PARTIE — les joueurs connectés sont : ${playerList}. Décris le contexte et l'arrivée des héros au point de départ du scénario "${gameState.scenario?.title || ""}" et amorce l'aventure.]`;

  const response = await callWithTimeout(
    anthropic.messages.create({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      system: buildSystemPrompt(),
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: userMessage, cache_control: { type: "ephemeral" } },
          ],
        },
      ],
    }),
    REQUEST_TIMEOUT_MS,
  );
  logCacheUsage(response);

  const text = response.content[0].text;

  gameState.history.push({ role: "user", content: userMessage });
  gameState.history.push({ role: "assistant", content: text });

  parseTags(text);
  saveState();

  return text;
}

// --- Parsing des balises ---------------------------------------------------

function parseTags(text) {
  // [PV:player_id:25] — l'ID correspond à la clé dans gameState.players
  const pvMatches = text.matchAll(/\[PV:([-\w]+):(\d+)\]/g);
  for (const match of pvMatches) {
    const [, playerId, hp] = match;
    if (gameState.players[playerId]) {
      gameState.players[playerId].hp = Math.max(0, parseInt(hp, 10));
      if (gameState.players[playerId].hp === 0) {
        gameState.players[playerId].alive = false;
      }
    }
  }

  // Demande de jet : [JET D20 REQUIS — NomJoueur] — on cherche le joueur par son nom.
  const rollMatch = text.match(/\[JET\s+D20\s+REQUIS\s*[—\-]\s*([^\]]+)\]/i);
  if (rollMatch) {
    const nameLower = rollMatch[1].trim().toLowerCase();
    for (const [id, p] of Object.entries(gameState.players)) {
      if (p.name.toLowerCase() === nameLower) {
        gameState.pendingRollFor = { player: id };
        break;
      }
    }
  }

  // Fin de partie
  if (text.includes("[FIN]")) {
    gameState.finished = true;
  }
}

/**
 * Renvoie le texte sans les balises techniques (pour affichage client).
 */
function stripTags(text) {
  return text
    .replace(/\[PV:[-\w]+:\d+\]/g, "")
    .replace(/\[JET\s+D20\s+REQUIS[^\]]*\]/gi, "")
    .replace(/\[FIN\]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// --- Helpers ---------------------------------------------------------------

function logCacheUsage(response) {
  const u = response.usage || {};
  console.log(
    `[CACHE] lecture=${u.cache_read_input_tokens || 0} ecriture=${u.cache_creation_input_tokens || 0} plein_tarif=${u.input_tokens || 0}`,
  );
}

function callWithTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("Timeout API Claude")), ms),
    ),
  ]);
}

module.exports = { askGM, openingNarration, parseTags, stripTags };

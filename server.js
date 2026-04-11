// Serveur Express principal — routes, SSE, broadcast.

require("dotenv").config();
const path = require("path");
const express = require("express");

const { gameState, resetState } = require("./game-state");
const { askGM, openingNarration, stripTags } = require("./gm");
const { SCENARIO } = require("./scenario");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// --- Pages joueurs ---------------------------------------------------------

const indexPath = path.join(__dirname, "public", "index.html");
app.get("/simil", (_req, res) => res.sendFile(indexPath));
app.get("/nathan", (_req, res) => res.sendFile(indexPath));
app.get("/", (_req, res) =>
  res.send(
    `<h1>La Crypte du Comte Rigobert</h1>
     <p>Joueurs : <a href="/simil">/simil</a> · <a href="/nathan">/nathan</a></p>`,
  ),
);

// --- SSE -------------------------------------------------------------------

const clients = new Map(); // res -> { player: 'simil'|'nathan'|null }

app.get("/events", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  const player = ["simil", "nathan"].includes(req.query.player)
    ? req.query.player
    : null;
  clients.set(res, { player });

  // Snapshot initial pour synchroniser un nouveau client.
  send(res, {
    type: "snapshot",
    started: gameState.started,
    finished: gameState.finished,
    objective: gameState.objective,
    intro: SCENARIO.intro,
    title: SCENARIO.title,
    players: gameState.players,
  });

  req.on("close", () => {
    clients.delete(res);
  });

  // Démarrage automatique : dès que les deux joueurs sont connectés.
  maybeStartGame();
});

function send(res, data) {
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function broadcast(data) {
  for (const res of clients.keys()) {
    send(res, data);
  }
}

function connectedPlayers() {
  const set = new Set();
  for (const { player } of clients.values()) {
    if (player) set.add(player);
  }
  return set;
}

// --- Démarrage de partie ---------------------------------------------------

let starting = false;

async function maybeStartGame() {
  if (gameState.started || starting) return;
  const connected = connectedPlayers();
  if (!connected.has("simil") || !connected.has("nathan")) return;

  starting = true;
  gameState.started = true;
  broadcast({
    type: "game_start",
    title: SCENARIO.title,
    intro: SCENARIO.intro,
    objective: SCENARIO.objective,
  });
  broadcast({ type: "hp_update", players: gameState.players });

  try {
    const text = await openingNarration();
    broadcast({
      type: "gm_message",
      text: stripTags(text),
      timestamp: Date.now(),
    });
    broadcast({ type: "hp_update", players: gameState.players });
    if (gameState.pendingRollFor) {
      broadcast({ type: "roll_requested", player: gameState.pendingRollFor.player });
    }
  } catch (err) {
    console.error("[GM] erreur ouverture :", err);
    broadcast({
      type: "error",
      message: "Le Maître du Jeu s'étouffe avec son parchemin… (erreur API)",
    });
  } finally {
    starting = false;
  }
}

// --- Action joueur ---------------------------------------------------------

let processing = false;

app.post("/action", async (req, res) => {
  const { player, text } = req.body || {};
  if (!player || !text || !gameState.players[player]) {
    return res.status(400).json({ error: "Paramètres invalides" });
  }
  if (!gameState.started) {
    return res.status(400).json({ error: "La partie n'a pas commencé" });
  }
  if (gameState.finished) {
    return res.status(400).json({ error: "La partie est terminée" });
  }
  if (processing) {
    return res.status(429).json({ error: "Le MJ écrit déjà…" });
  }

  processing = true;
  res.json({ ok: true });

  broadcast({
    type: "player_action",
    player,
    text,
    timestamp: Date.now(),
  });

  try {
    // Si le MJ avait demandé un jet et que le joueur agit sans dé, on consomme l'attente.
    gameState.pendingRollFor = null;

    const narration = await askGM(text, gameState.players[player]);
    broadcast({
      type: "gm_message",
      text: stripTags(narration),
      timestamp: Date.now(),
    });
    broadcast({ type: "hp_update", players: gameState.players });

    if (gameState.pendingRollFor) {
      broadcast({ type: "roll_requested", player: gameState.pendingRollFor.player });
    }
    if (gameState.finished) {
      broadcast({
        type: "game_over",
        message: "🏆 La Cloche Dorée est récupérée. Patelin-sur-Boue est sauvé !",
      });
    }
  } catch (err) {
    console.error("[GM] erreur action :", err);
    broadcast({
      type: "error",
      message: "Le Maître du Jeu bafouille… (erreur API)",
    });
  } finally {
    processing = false;
  }
});

// --- Lancer de dé ----------------------------------------------------------

app.post("/roll", async (req, res) => {
  const { player, die, value } = req.body || {};
  if (!player || !die || typeof value !== "number" || !gameState.players[player]) {
    return res.status(400).json({ error: "Paramètres invalides" });
  }

  broadcast({ type: "dice_roll", player, die, value });

  // Si un d20 est requis pour ce joueur et que c'est lui qui le lance,
  // on rejoue le MJ avec le résultat du dé sans nouvelle action textuelle.
  const pending = gameState.pendingRollFor;
  if (
    pending &&
    pending.player === player &&
    die.toLowerCase() === "d20" &&
    !processing &&
    gameState.started &&
    !gameState.finished
  ) {
    gameState.pendingRollFor = null;
    processing = true;
    res.json({ ok: true });

    try {
      const narration = await askGM(
        "(jet de dé en réponse à la demande du MJ)",
        gameState.players[player],
        { die, value },
      );
      broadcast({
        type: "gm_message",
        text: stripTags(narration),
        timestamp: Date.now(),
      });
      broadcast({ type: "hp_update", players: gameState.players });
      if (gameState.pendingRollFor) {
        broadcast({ type: "roll_requested", player: gameState.pendingRollFor.player });
      }
      if (gameState.finished) {
        broadcast({
          type: "game_over",
          message: "🏆 La Cloche Dorée est récupérée. Patelin-sur-Boue est sauvé !",
        });
      }
    } catch (err) {
      console.error("[GM] erreur dé :", err);
      broadcast({ type: "error", message: "Le Maître du Jeu s'emmêle dans ses dés…" });
    } finally {
      processing = false;
    }
    return;
  }

  res.json({ ok: true });
});

// --- Reset -----------------------------------------------------------------

app.post("/admin/reset", (_req, res) => {
  resetState();
  broadcast({ type: "reset" });
  res.json({ ok: true });
  // Si les deux joueurs sont toujours connectés, on relance immédiatement.
  maybeStartGame();
});

// --- Lancement -------------------------------------------------------------

if (!process.env.ANTHROPIC_API_KEY) {
  console.warn(
    "[WARN] ANTHROPIC_API_KEY manquante — le MJ ne pourra pas répondre. Crée un .env (voir .env.example).",
  );
}

app.listen(PORT, () => {
  console.log(`🏰 La Crypte tourne sur http://localhost:${PORT}`);
  console.log(`   Simil  → http://localhost:${PORT}/simil`);
  console.log(`   Nathan → http://localhost:${PORT}/nathan`);
});

// Serveur Express principal — routes, SSE, broadcast.

require("dotenv").config();
const path = require("path");
const express = require("express");

const { gameState, resetState, setupPlayers, restoreState, PLAYER_COLORS } = require("./game-state");
const { askGM, openingNarration, stripTags } = require("./gm");
const { SCENARIOS, CLASSES } = require("./scenario");
const db = require("./db");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// --- Page d'accueil --------------------------------------------------------

app.get("/", (_req, res) => res.redirect("/admin"));

// --- Page admin ------------------------------------------------------------

app.get("/admin", (_req, res) =>
  res.sendFile(path.join(__dirname, "public", "admin.html")),
);

// --- API admin -------------------------------------------------------------

// Statut actuel de la partie (pour la page admin).
app.get("/admin/status", (_req, res) => {
  res.json({
    configured: gameState.configured,
    started: gameState.started,
    finished: gameState.finished,
    players: Object.fromEntries(
      Object.entries(gameState.players).map(([id, p]) => [
        id,
        { name: p.name, character: p.character, emoji: p.emoji, color: p.color },
      ]),
    ),
  });
});

// Scénarios disponibles (résumés sans le gmPrompt).
app.get("/api/scenarios", (_req, res) => {
  const list = Object.values(SCENARIOS).map(({ id, title, duration, synopsis }) => ({
    id, title, duration, synopsis,
  }));
  res.json(list);
});

// Classes disponibles (pour le formulaire admin).
app.get("/api/classes", (_req, res) => res.json(CLASSES));

// Configuration d'une nouvelle partie.
// Body: { players: [{ name: string, classId: string }] }
app.post("/admin/setup", (req, res) => {
  const { players, scenarioId } = req.body || {};
  if (!Array.isArray(players) || players.length < 1 || players.length > 6) {
    return res.status(400).json({ error: "Il faut entre 1 et 6 joueurs." });
  }
  if (!scenarioId || !SCENARIOS[scenarioId]) {
    return res.status(400).json({ error: "Scénario invalide ou manquant." });
  }
  for (const p of players) {
    if (!p.name || typeof p.name !== "string" || !p.name.trim()) {
      return res.status(400).json({ error: "Chaque joueur doit avoir un nom." });
    }
    if (!CLASSES[p.classId]) {
      return res.status(400).json({ error: `Classe inconnue : ${p.classId}` });
    }
  }

  // Construire les configs joueurs à partir des classes choisies.
  const configs = players.map((p, i) => {
    const cls = CLASSES[p.classId];
    const id = toSlug(p.name.trim());
    return {
      id,
      name: p.name.trim(),
      character: cls.name,
      emoji: cls.emoji,
      hp: cls.hp,
      maxHp: cls.hp,
      flaw: cls.flaw,
      stats: { ...cls.stats },
      color: PLAYER_COLORS[i % PLAYER_COLORS.length],
    };
  });

  // Vérifier les doublons d'ID (deux joueurs avec le même nom slugifié).
  const ids = configs.map((c) => c.id);
  if (new Set(ids).size !== ids.length) {
    return res.status(400).json({ error: "Deux joueurs ont le même nom (ou des noms trop similaires)." });
  }

  setupPlayers(configs, SCENARIOS[scenarioId]);
  starting = false;
  broadcast({ type: "reset" });

  const origin = `${req.protocol}://${req.get("host")}`;
  res.json({
    ok: true,
    players: configs.map((c) => ({
      id: c.id,
      name: c.name,
      character: c.character,
      emoji: c.emoji,
      color: c.color,
      url: `${origin}/${c.id}`,
    })),
  });
});

// --- SSE -------------------------------------------------------------------

const clients = new Map(); // res -> { player: string|null }

app.get("/events", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  const player =
    req.query.player && gameState.players[req.query.player]
      ? req.query.player
      : null;
  clients.set(res, { player });

  // Snapshot initial pour synchroniser un nouveau client.
  send(res, {
    type: "snapshot",
    configured: gameState.configured,
    started: gameState.started,
    finished: gameState.finished,
    objective: gameState.objective,
    intro: gameState.scenario?.intro || "",
    title: gameState.scenario?.title || "",
    players: gameState.players,
  });

  req.on("close", () => {
    clients.delete(res);
  });

  // Démarrage automatique : dès que tous les joueurs configurés sont connectés.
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
  if (!gameState.configured || gameState.started || starting) return;

  const playerIds = Object.keys(gameState.players);
  if (playerIds.length === 0) return;

  // Attendre que tous les joueurs configurés soient connectés.
  const connected = connectedPlayers();
  if (!playerIds.every((id) => connected.has(id))) return;

  starting = true;
  gameState.started = true;
  broadcast({
    type: "game_start",
    title: gameState.scenario?.title || "",
    intro: gameState.scenario?.intro || "",
    objective: gameState.scenario?.objective || "",
  });
  broadcast({ type: "hp_update", players: gameState.players });

  // Si l'historique existe déjà, c'est une reprise depuis une sauvegarde —
  // pas besoin de narration d'ouverture, on informe juste les joueurs.
  if (gameState.history.length > 0) {
    broadcast({
      type: "gm_message",
      text: "… La brume se dissipe. L'aventure reprend là où elle s'était arrêtée.",
      timestamp: Date.now(),
    });
    starting = false;
    return;
  }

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
        message: gameState.scenario?.victoryMessage || "🏆 La partie est terminée !",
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
          message: gameState.scenario?.victoryMessage || "🏆 La partie est terminée !",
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
  starting = false;
  broadcast({ type: "reset" });
  res.json({ ok: true });
  // Si tous les joueurs sont toujours connectés, on relance immédiatement.
  maybeStartGame();
});

// --- Historique ------------------------------------------------------------

// Retourne l'historique brut de la partie pour affichage dans le panneau log.
app.get("/history", (_req, res) => {
  res.json(gameState.history);
});

// --- Sauvegardes -----------------------------------------------------------

// Lister toutes les sauvegardes.
app.get("/admin/saves", (_req, res) => {
  res.json(db.listSaves());
});

// Sauvegarde manuelle.
// Body: { name: string }
app.post("/admin/saves", (req, res) => {
  const { name } = req.body || {};
  if (!name || !name.trim()) {
    return res.status(400).json({ error: "Nom de sauvegarde requis." });
  }
  if (!gameState.configured) {
    return res.status(400).json({ error: "Aucune partie configurée à sauvegarder." });
  }
  const id = db.createSave(name.trim(), structuredClone(gameState), false);
  res.json({ ok: true, id });
});

// Charger une sauvegarde : restaure l'état et notifie tous les clients.
app.post("/admin/saves/:id/load", (req, res) => {
  const save = db.loadSave(parseInt(req.params.id, 10));
  if (!save) return res.status(404).json({ error: "Sauvegarde introuvable." });

  restoreState(save.state);
  starting = false;
  processing = false;

  // Notifier les clients : reset puis nouveau snapshot.
  broadcast({ type: "reset" });
  broadcast({
    type: "snapshot",
    configured: gameState.configured,
    started: gameState.started,
    finished: gameState.finished,
    objective: gameState.objective,
    intro: gameState.scenario?.intro || "",
    title: gameState.scenario?.title || "",
    players: gameState.players,
  });

  res.json({ ok: true });
  // Déclencher le démarrage si tous les joueurs sont déjà connectés.
  maybeStartGame();
});

// Supprimer une sauvegarde.
app.delete("/admin/saves/:id", (req, res) => {
  db.deleteSave(parseInt(req.params.id, 10));
  res.json({ ok: true });
});

// --- Autosave --------------------------------------------------------------

// Lire la configuration de la sauvegarde automatique.
app.get("/admin/autosave", (_req, res) => {
  res.json(db.getAutosaveConfig());
});

// Mettre à jour la configuration de la sauvegarde automatique.
// Body: { enabled: boolean, intervalMinutes: number }
app.post("/admin/autosave", (req, res) => {
  const { enabled, intervalMinutes } = req.body || {};
  const mins = Math.max(1, Math.min(60, parseInt(intervalMinutes, 10) || 5));
  db.setAutosaveConfig(!!enabled, mins);
  applyAutosaveConfig();
  res.json({ ok: true, enabled: !!enabled, intervalMinutes: mins });
});

// --- Timer d'autosave ------------------------------------------------------

let autosaveTimer = null;

// Démarre ou redémarre le timer selon la configuration stockée en base.
function applyAutosaveConfig() {
  if (autosaveTimer) {
    clearInterval(autosaveTimer);
    autosaveTimer = null;
  }
  const config = db.getAutosaveConfig();
  if (!config.enabled) return;
  autosaveTimer = setInterval(performAutosave, config.intervalMinutes * 60 * 1000);
  console.log(`[AUTOSAVE] Timer activé — toutes les ${config.intervalMinutes} min`);
}

// Effectue une sauvegarde automatique si une partie est en cours.
function performAutosave() {
  if (!gameState.started || gameState.finished) return;
  const stateCopy = structuredClone(gameState);
  const existingId = db.getAutosaveId();
  if (existingId) {
    db.updateSave(existingId, stateCopy);
    console.log("[AUTOSAVE] Sauvegarde automatique mise à jour");
  } else {
    db.createSave("Sauvegarde automatique", stateCopy, true);
    console.log("[AUTOSAVE] Première sauvegarde automatique créée");
  }
}

// Appliquer la configuration au démarrage du serveur.
applyAutosaveConfig();

// --- Pages joueurs (route dynamique — doit rester en dernier) --------------

const indexPath = path.join(__dirname, "public", "index.html");

app.get("/:player", (req, res) => {
  const playerId = req.params.player;
  if (!gameState.configured || !gameState.players[playerId]) {
    return res
      .status(404)
      .send(
        `<h2>Joueur inconnu</h2><p>La partie n'est pas encore configurée ou ce joueur n'existe pas.</p><p><a href="/admin">→ Page d'administration</a></p>`,
      );
  }
  res.sendFile(indexPath);
});

// --- Helpers ---------------------------------------------------------------

// Convertit un nom en slug URL-safe (ex: "Jean-Paul" → "jean-paul").
function toSlug(name) {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "");
}

// --- Lancement -------------------------------------------------------------

if (!process.env.ANTHROPIC_API_KEY) {
  console.warn(
    "[WARN] ANTHROPIC_API_KEY manquante — le MJ ne pourra pas répondre. Crée un .env (voir .env.example).",
  );
}

app.listen(PORT, () => {
  console.log(`🏰 La Crypte tourne sur http://localhost:${PORT}`);
  console.log(`   Administration → http://localhost:${PORT}/admin`);
});

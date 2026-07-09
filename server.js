// Serveur Express principal — routes, SSE, broadcast.

require("dotenv").config();
const path = require("path");
const express = require("express");

const { gameState, resetState, setupPlayers, restoreState, PLAYER_COLORS, nextInstanceId } = require("./game-state");
const { askGM, openingNarration, stripTags } = require("./gm");
const { SCENARIOS, CLASSES, ITEMS } = require("./scenario");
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

// Catalogue des objets (pour le panneau d'inventaire joueur).
app.get("/api/items", (_req, res) => res.json(ITEMS));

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
      classId: p.classId, // conservé pour reconstruire le kit de départ lors d'un reset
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

// Retourne une copie de gameState.players sans les inventaires — l'inventaire
// d'un joueur est privé, il ne doit jamais être diffusé aux autres via
// broadcast() (contrairement aux PV/stats, visibles de tous sur les cartes
// joueurs). Chaque joueur ne reçoit son propre inventaire que via le snapshot
// initial (champ dédié) ou les événements ciblés inventory_update.
function sanitizePlayersForBroadcast(players) {
  const copy = {};
  for (const [id, p] of Object.entries(players)) {
    const { inventory, inventorySeq, ...rest } = p;
    copy[id] = rest;
  }
  return copy;
}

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
    players: sanitizePlayersForBroadcast(gameState.players),
    inventory: player ? gameState.players[player]?.inventory || [] : undefined,
    thinking: processing,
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

// Envoie un événement uniquement aux connexions SSE d'un joueur donné
// (contrairement à broadcast() qui envoie à tout le monde) — utilisé pour
// les événements privés d'inventaire (mise à jour, offre d'objet).
function sendToPlayer(playerId, data) {
  for (const [res, meta] of clients.entries()) {
    if (meta.player === playerId) send(res, data);
  }
}

function connectedPlayers() {
  const set = new Set();
  for (const { player } of clients.values()) {
    if (player) set.add(player);
  }
  return set;
}

// --- Inventaire : helpers ----------------------------------------------------

// Trouve une instance précise dans l'inventaire d'un joueur.
function findInventoryInstance(player, instanceId) {
  return (player.inventory || []).find((inst) => inst.instanceId === instanceId);
}

// Retire une instance de l'inventaire d'un joueur.
function removeInventoryInstance(player, instanceId) {
  const idx = player.inventory.findIndex((inst) => inst.instanceId === instanceId);
  if (idx !== -1) player.inventory.splice(idx, 1);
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
  broadcast({ type: "hp_update", players: sanitizePlayersForBroadcast(gameState.players) });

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
    broadcast({ type: "hp_update", players: sanitizePlayersForBroadcast(gameState.players) });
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
  broadcast({ type: "gm_thinking", thinking: true });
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
    broadcast({ type: "hp_update", players: sanitizePlayersForBroadcast(gameState.players) });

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
    broadcast({ type: "gm_thinking", thinking: false });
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
    broadcast({ type: "gm_thinking", thinking: true });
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
      broadcast({ type: "hp_update", players: sanitizePlayersForBroadcast(gameState.players) });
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
      broadcast({ type: "gm_thinking", thinking: false });
    }
    return;
  }

  res.json({ ok: true });
});

// --- Inventaire : actions mécaniques (pas d'appel MJ) -----------------------

// Équipe une arme/armure/anneau — vérifie le prérequis de statistique et
// déséquipe automatiquement l'objet précédent du même emplacement
// (1 arme + 1 armure équipables simultanément, anneaux illimités).
app.post("/action-equip", (req, res) => {
  const { player: playerId, instanceId } = req.body || {};
  if (!gameState.started || gameState.finished) {
    return res.status(400).json({ error: "La partie n'est pas en cours." });
  }
  const player = gameState.players[playerId];
  if (!player) return res.status(400).json({ error: "Joueur inconnu." });
  const instance = findInventoryInstance(player, instanceId);
  if (!instance) return res.status(404).json({ error: "Objet introuvable." });
  const item = ITEMS[instance.itemId];
  if (!item || !["arme", "armure", "anneau"].includes(item.category)) {
    return res.status(400).json({ error: "Cet objet ne peut pas être équipé." });
  }
  if (instance.equipped) {
    return res.status(400).json({ error: "Cet objet est déjà équipé." });
  }
  if (item.statRequirement) {
    const { stat, min } = item.statRequirement;
    if ((player.stats[stat] || 0) < min) {
      return res.status(400).json({
        error: `Prérequis non atteint : ${stat} ≥ ${min} requis pour équiper ${item.name}.`,
      });
    }
  }
  if (item.category === "arme" || item.category === "armure") {
    for (const inst of player.inventory) {
      const other = ITEMS[inst.itemId];
      if (inst.equipped && other && other.category === item.category) {
        inst.equipped = false;
      }
    }
  }
  instance.equipped = true;
  sendToPlayer(playerId, { type: "inventory_update", inventory: player.inventory });
  res.json({ ok: true, inventory: player.inventory });
});

// Enlève un objet équipé, sans condition.
app.post("/action-unequip", (req, res) => {
  const { player: playerId, instanceId } = req.body || {};
  const player = gameState.players[playerId];
  if (!player) return res.status(400).json({ error: "Joueur inconnu." });
  const instance = findInventoryInstance(player, instanceId);
  if (!instance) return res.status(404).json({ error: "Objet introuvable." });
  instance.equipped = false;
  sendToPlayer(playerId, { type: "inventory_update", inventory: player.inventory });
  res.json({ ok: true, inventory: player.inventory });
});

// Donne un objet (ou une partie d'une pile) à un autre joueur.
app.post("/action-give", (req, res) => {
  const { fromPlayer, toPlayer, instanceId, quantity } = req.body || {};
  if (!gameState.started || gameState.finished) {
    return res.status(400).json({ error: "La partie n'est pas en cours." });
  }
  const source = gameState.players[fromPlayer];
  const target = gameState.players[toPlayer];
  if (!source || !target) return res.status(400).json({ error: "Joueur inconnu." });
  if (fromPlayer === toPlayer) {
    return res.status(400).json({ error: "Impossible de se donner un objet à soi-même." });
  }
  if (!source.alive || !target.alive) {
    return res.status(400).json({ error: "Un des joueurs n'est pas en état de faire cet échange." });
  }
  const instance = findInventoryInstance(source, instanceId);
  if (!instance) return res.status(404).json({ error: "Objet introuvable." });
  const item = ITEMS[instance.itemId];
  if (!item) return res.status(400).json({ error: "Objet inconnu." });

  if (item.stackable) {
    const qty = Math.max(1, parseInt(quantity, 10) || 1);
    if (qty > instance.quantity) {
      return res.status(400).json({ error: "Quantité demandée supérieure à la quantité possédée." });
    }
    instance.quantity -= qty;
    if (instance.quantity <= 0) removeInventoryInstance(source, instance.instanceId);
    const existing = target.inventory.find((inst) => inst.itemId === item.id && !inst.equipped);
    if (existing) {
      existing.quantity += qty;
    } else {
      target.inventory.push({
        instanceId: nextInstanceId(target, item.id),
        itemId: item.id,
        quantity: qty,
        equipped: false,
        state: structuredClone(instance.state || {}),
      });
    }
  } else {
    removeInventoryInstance(source, instance.instanceId);
    target.inventory.push({ ...instance, instanceId: nextInstanceId(target, item.id), equipped: false });
  }

  sendToPlayer(fromPlayer, { type: "inventory_update", inventory: source.inventory });
  sendToPlayer(toPlayer, { type: "inventory_update", inventory: target.inventory });
  res.json({ ok: true });
});

// Détruit un objet (ou une unité d'une pile) — la confirmation est faite
// côté client, mais le serveur exige aussi confirm:true en défense en profondeur.
app.post("/action-destroy", (req, res) => {
  const { player: playerId, instanceId, confirm } = req.body || {};
  const player = gameState.players[playerId];
  if (!player) return res.status(400).json({ error: "Joueur inconnu." });
  if (confirm !== true) {
    return res.status(400).json({ error: "Confirmation requise pour détruire un objet." });
  }
  const instance = findInventoryInstance(player, instanceId);
  if (!instance) return res.status(404).json({ error: "Objet introuvable." });
  if (instance.quantity > 1) {
    instance.quantity -= 1;
  } else {
    removeInventoryInstance(player, instanceId);
  }
  sendToPlayer(playerId, { type: "inventory_update", inventory: player.inventory });
  res.json({ ok: true, inventory: player.inventory });
});

// Cuisine un aliment cru (mécanique, ne déclenche pas d'appel MJ).
app.post("/action-cook", (req, res) => {
  const { player: playerId, instanceId } = req.body || {};
  const player = gameState.players[playerId];
  if (!player) return res.status(400).json({ error: "Joueur inconnu." });
  const instance = findInventoryInstance(player, instanceId);
  if (!instance) return res.status(404).json({ error: "Objet introuvable." });
  const item = ITEMS[instance.itemId];
  if (!item || item.category !== "nourriture") {
    return res.status(400).json({ error: "Cet objet ne peut pas être cuisiné." });
  }
  if (instance.state?.cuisine) {
    return res.status(400).json({ error: "Cet aliment est déjà cuisiné." });
  }
  instance.state = { ...instance.state, cuisine: true };
  sendToPlayer(playerId, { type: "inventory_update", inventory: player.inventory });
  res.json({ ok: true, inventory: player.inventory });
});

// --- Inventaire : actions narratives (appellent le MJ, verrou processing) --

// Applique une action narrative sur un objet (boire/consommer/lire/apprendre) :
// consomme l'objet puis relance le MJ avec un message synthétique, sous le
// même verrou `processing` qu'une action classique (/action).
async function runItemAction(res, playerId, instanceId, buildActionText, { requiredCategory, extraValidate } = {}) {
  if (!gameState.started || gameState.finished) {
    return res.status(400).json({ error: "La partie n'est pas en cours." });
  }
  const player = gameState.players[playerId];
  if (!player) return res.status(400).json({ error: "Joueur inconnu." });
  const instance = findInventoryInstance(player, instanceId);
  if (!instance) return res.status(404).json({ error: "Objet introuvable." });
  const item = ITEMS[instance.itemId];
  if (!item || (requiredCategory && item.category !== requiredCategory)) {
    return res.status(400).json({ error: "Cet objet ne peut pas faire l'objet de cette action." });
  }
  if (extraValidate) {
    const error = extraValidate(item, player, instance);
    if (error) return res.status(400).json({ error });
  }
  if (processing) {
    return res.status(429).json({ error: "Le MJ écrit déjà…" });
  }

  processing = true;
  broadcast({ type: "gm_thinking", thinking: true });
  res.json({ ok: true });

  if (instance.quantity > 1) instance.quantity -= 1;
  else removeInventoryInstance(player, instanceId);
  sendToPlayer(playerId, { type: "inventory_update", inventory: player.inventory });

  try {
    gameState.pendingRollFor = null;
    const narration = await askGM(buildActionText(item, player), player);
    broadcast({ type: "gm_message", text: stripTags(narration), timestamp: Date.now() });
    broadcast({ type: "hp_update", players: sanitizePlayersForBroadcast(gameState.players) });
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
    console.error("[GM] erreur action objet :", err);
    broadcast({ type: "error", message: "Le Maître du Jeu bafouille… (erreur API)" });
  } finally {
    processing = false;
    broadcast({ type: "gm_thinking", thinking: false });
  }
}

app.post("/action-drink", (req, res) => {
  const { player, instanceId } = req.body || {};
  runItemAction(res, player, instanceId, (item, p) => `${p.name} boit ${item.name}.`, {
    requiredCategory: "potion",
  });
});

app.post("/action-consume", (req, res) => {
  const { player, instanceId } = req.body || {};
  runItemAction(res, player, instanceId, (item, p) => `${p.name} mange ${item.name}.`, {
    requiredCategory: "nourriture",
  });
});

app.post("/action-scroll-use", (req, res) => {
  const { player, instanceId } = req.body || {};
  runItemAction(res, player, instanceId, (item, p) => `${p.name} lit un parchemin : ${item.name}.`, {
    requiredCategory: "parchemin",
  });
});

app.post("/action-scroll-learn", (req, res) => {
  const { player, instanceId } = req.body || {};
  runItemAction(
    res,
    player,
    instanceId,
    (item, p) => `${p.name} étudie et apprend le parchemin : ${item.name}.`,
    {
      requiredCategory: "parchemin",
      extraValidate: (item, p) => {
        if (!item.learnable) return "Ce parchemin ne peut pas être appris.";
        if (p.character !== "Mage") return "Seul un Mage peut apprendre un parchemin.";
        return null;
      },
    },
  );
});

// --- Inventaire : offre d'objet ciblée ("Utiliser sur") ---------------------
// Mécanisme calqué sur pendingRollFor : le serveur pose une offre en attente,
// notifie uniquement la cible en SSE, et n'applique l'effet (avec appel MJ)
// qu'après acceptation explicite.

app.post("/action-use-on", (req, res) => {
  const { fromPlayer, toPlayer, instanceId } = req.body || {};
  if (!gameState.started || gameState.finished) {
    return res.status(400).json({ error: "La partie n'est pas en cours." });
  }
  const source = gameState.players[fromPlayer];
  const target = gameState.players[toPlayer];
  if (!source || !target) return res.status(400).json({ error: "Joueur inconnu." });
  if (fromPlayer === toPlayer) return res.status(400).json({ error: "Impossible de cibler soi-même." });
  if (!source.alive || !target.alive) {
    return res.status(400).json({ error: "Un des joueurs n'est pas en état de faire cette action." });
  }
  if (gameState.pendingItemOffer) {
    return res.status(400).json({ error: "Une offre d'objet est déjà en attente." });
  }
  const instance = findInventoryInstance(source, instanceId);
  if (!instance) return res.status(404).json({ error: "Objet introuvable." });
  const item = ITEMS[instance.itemId];
  if (!item || item.category !== "potion") {
    return res.status(400).json({ error: "Cet objet ne peut pas être utilisé sur un autre joueur." });
  }

  gameState.pendingItemOffer = { fromPlayer, toPlayer, instanceId, itemId: item.id };
  sendToPlayer(toPlayer, { type: "item_offer", fromPlayer, itemId: item.id, itemName: item.name });
  res.json({ ok: true });
});

app.post("/action-use-on/respond", async (req, res) => {
  const { toPlayer, accept } = req.body || {};
  const pending = gameState.pendingItemOffer;
  if (!pending || pending.toPlayer !== toPlayer) {
    return res.status(400).json({ error: "Aucune offre d'objet en attente pour ce joueur." });
  }

  if (!accept) {
    gameState.pendingItemOffer = null;
    sendToPlayer(pending.fromPlayer, { type: "item_offer_declined", toPlayer });
    return res.json({ ok: true });
  }

  if (processing) {
    return res.status(429).json({ error: "Le MJ écrit déjà…" });
  }

  const source = gameState.players[pending.fromPlayer];
  const target = gameState.players[pending.toPlayer];
  const instance = source && findInventoryInstance(source, pending.instanceId);
  const item = ITEMS[pending.itemId];
  if (!source || !target || !instance || !item) {
    gameState.pendingItemOffer = null;
    return res.status(400).json({ error: "L'objet ou l'un des joueurs n'existe plus." });
  }

  gameState.pendingItemOffer = null;
  if (instance.quantity > 1) instance.quantity -= 1;
  else removeInventoryInstance(source, instance.instanceId);
  sendToPlayer(pending.fromPlayer, { type: "inventory_update", inventory: source.inventory });

  processing = true;
  broadcast({ type: "gm_thinking", thinking: true });
  res.json({ ok: true });

  try {
    gameState.pendingRollFor = null;
    const narration = await askGM(
      `${source.name} utilise ${item.name} sur ${target.name}, qui accepte.`,
      source,
    );
    broadcast({ type: "gm_message", text: stripTags(narration), timestamp: Date.now() });
    broadcast({ type: "hp_update", players: sanitizePlayersForBroadcast(gameState.players) });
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
    console.error("[GM] erreur utilisation d'objet :", err);
    broadcast({ type: "error", message: "Le Maître du Jeu bafouille… (erreur API)" });
  } finally {
    processing = false;
    broadcast({ type: "gm_thinking", thinking: false });
  }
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
  // Une offre d'objet en attente au moment de la sauvegarde n'a plus de sens
  // après rechargement (la cible pourrait ne plus être connectée au bon moment).
  gameState.pendingItemOffer = null;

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
    players: sanitizePlayersForBroadcast(gameState.players),
  });
  // Ce snapshot n'inclut pas les inventaires (diffusé à tout le monde) —
  // on renvoie à chaque joueur connecté son propre inventaire restauré.
  for (const [id, player] of Object.entries(gameState.players)) {
    sendToPlayer(id, { type: "inventory_update", inventory: player.inventory || [] });
  }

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

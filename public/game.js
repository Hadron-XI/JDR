// Logique client : SSE, dés, envoi d'actions.

// Récupère l'identifiant du joueur depuis l'URL (ex: /simil → "simil").
const PLAYER_ID = window.location.pathname.split("/").filter(Boolean)[0] || "";

// Stocke les données des joueurs reçues depuis le serveur (snapshot).
let allPlayers = {};

// Vrai une fois la partie terminée (empêche l'indicateur de réactiver l'action).
let gameFinished = false;

// Reflète l'état "le MJ réfléchit" annoncé par le serveur (verrou `processing`).
let gmIsThinking = false;

// --- DOM helpers -----------------------------------------------------------

const log = document.getElementById("log");
const lastRoll = document.getElementById("last-roll");
const objectiveEl = document.getElementById("objective");
const playersSection = document.getElementById("players-section");
const gmThinking = document.getElementById("gm-thinking");

// Affiche/masque l'indicateur "le MJ réfléchit" et verrouille l'action pendant ce temps.
function setThinking(thinking) {
  gmIsThinking = thinking;
  gmThinking.hidden = !thinking;
  if (gameFinished) return;
  document.getElementById("action-input").disabled = thinking;
  document.querySelector(".action button").disabled = thinking;
}

function appendEntry({ kind, speaker, text, color }) {
  const entry = document.createElement("div");
  entry.className = `entry ${kind}`;
  if (speaker) {
    const s = document.createElement("span");
    s.className = "speaker";
    if (color) s.style.color = color;
    s.textContent = `${speaker} :`;
    entry.appendChild(s);
  }
  const t = document.createElement("span");
  t.className = "text";
  t.textContent = text;
  entry.appendChild(t);
  log.appendChild(entry);
  log.scrollTop = log.scrollHeight;
}

function appendSystem(text) {
  const entry = document.createElement("div");
  entry.className = "entry system";
  entry.textContent = text;
  log.appendChild(entry);
  log.scrollTop = log.scrollHeight;
}

function appendRollPrompt(player) {
  const div = document.createElement("div");
  div.className = "roll-prompt";
  const p = allPlayers[player];
  const who = p ? `${p.emoji} ${p.name}` : player;
  div.textContent =
    player === PLAYER_ID
      ? `🎲 Le MJ te demande un jet de d20 — clique sur d20 !`
      : `🎲 Le MJ attend un jet de d20 de ${who}…`;
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
}

// Construit ou reconstruit les cartes joueurs à partir des données serveur.
function renderPlayers(players) {
  allPlayers = players;
  playersSection.innerHTML = "";
  for (const [id, p] of Object.entries(players)) {
    playersSection.appendChild(buildPlayerCard(id, p));
  }
}

function buildPlayerCard(id, p) {
  const card = document.createElement("article");
  card.className = "player" + (id === PLAYER_ID ? " me" : "");
  card.id = `card-${id}`;
  card.style.setProperty("--player-color", p.color || "var(--gold)");

  const stats = p.stats
    ? `<ul class="stats">
        <li>FOR <b>${p.stats.force}</b></li>
        <li>DEX <b>${p.stats.dexterite}</b></li>
        <li>CON <b>${p.stats.constitution}</b></li>
        <li>INT <b>${p.stats.intelligence}</b></li>
        <li>SAG <b>${p.stats.sagesse}</b></li>
        <li>CHA <b>${p.stats.charisme}</b></li>
      </ul>`
    : "";

  card.innerHTML = `
    <header>
      <span class="emoji">${p.emoji}</span>
      <div>
        <h2>${p.name}</h2>
        <p class="class">${p.character}</p>
      </div>
    </header>
    <div class="hp">
      <div class="hp-bar"><div class="hp-fill" id="hp-fill-${id}"></div></div>
      <span id="hp-text-${id}">${p.hp} / ${p.maxHp}</span>
    </div>
    ${stats}
  `;
  return card;
}

function updateHP(players) {
  for (const [id, p] of Object.entries(players)) {
    // Mettre à jour les données en mémoire.
    if (allPlayers[id]) {
      allPlayers[id].hp = p.hp;
      allPlayers[id].alive = p.alive;
    }
    const text = document.getElementById(`hp-text-${id}`);
    const fill = document.getElementById(`hp-fill-${id}`);
    if (text) text.textContent = `${p.hp} / ${p.maxHp}`;
    if (fill) {
      const pct = Math.max(0, (p.hp / p.maxHp) * 100);
      fill.style.width = `${pct}%`;
      fill.classList.toggle("low", pct < 35);
    }
  }
}

// --- SSE -------------------------------------------------------------------

const evtSource = new EventSource(`/events?player=${PLAYER_ID}`);

evtSource.onopen = () => {
  appendSystem("Connecté au serveur.");
};

evtSource.onerror = () => {
  appendSystem("⚠️ Connexion perdue, tentative de reconnexion…");
};

evtSource.onmessage = (e) => {
  let event;
  try {
    event = JSON.parse(e.data);
  } catch {
    return;
  }

  switch (event.type) {
    case "snapshot": {
      objectiveEl.textContent = event.objective || "";
      if (event.players && Object.keys(event.players).length > 0) {
        renderPlayers(event.players);
        updateHP(event.players);
      }
      // Le snapshot ne transmet pas les inventaires dans `players` (privés,
      // voir sanitizePlayersForBroadcast côté serveur) — le nôtre arrive à
      // part, dans event.inventory.
      if (allPlayers[PLAYER_ID] && event.inventory) {
        allPlayers[PLAYER_ID].inventory = event.inventory;
        if (inventoryPanel.classList.contains("open")) renderInventoryTab(activeCat);
      }
      // Mettre à jour le titre et le label "tu es" avec les données du joueur.
      const me = event.players && event.players[PLAYER_ID];
      const title = event.title || "🏰";
      document.getElementById("game-title").textContent = `🏰 ${title}`;
      if (me) {
        document.title = `${me.emoji} ${me.name} — ${title}`;
        document.getElementById("who").textContent = `Tu es ${me.emoji} ${me.name}.`;
      }
      if (event.started) appendSystem("Partie déjà en cours.");
      else if (event.configured) appendSystem("En attente des autres joueurs…");
      else appendSystem("En attente de la configuration par l'administrateur…");
      gameFinished = !!event.finished;
      setThinking(!!event.thinking);
      break;
    }

    case "game_start":
      objectiveEl.textContent = event.objective;
      appendEntry({
        kind: "system",
        text: event.intro,
      });
      appendSystem("La partie commence !");
      break;

    case "gm_message":
      appendEntry({ kind: "gm", speaker: "🎲 MJ", text: event.text });
      maybeRefreshHistory();
      break;

    case "player_action": {
      const p = allPlayers[event.player];
      appendEntry({
        kind: "player",
        speaker: p ? `${p.emoji} ${p.name}` : event.player,
        text: event.text,
        color: p?.color,
      });
      break;
    }

    case "dice_roll": {
      const p = allPlayers[event.player];
      const who = p ? `${p.emoji} ${p.name}` : event.player;
      const flair =
        event.die === "d20" && event.value === 20
          ? " 🌟 critique !"
          : event.die === "d20" && event.value === 1
            ? " 💀 désastre…"
            : "";
      appendEntry({
        kind: "dice",
        text: `🎲 ${who} lance ${event.die} → ${event.value}${flair}`,
      });
      if (event.player === PLAYER_ID) {
        lastRoll.textContent = `Dernier jet : ${event.die} → ${event.value}`;
      }
      break;
    }

    case "hp_update":
      updateHP(event.players);
      break;

    case "roll_requested":
      appendRollPrompt(event.player);
      break;

    case "gm_thinking":
      setThinking(!!event.thinking);
      break;

    case "inventory_update":
      if (allPlayers[PLAYER_ID]) allPlayers[PLAYER_ID].inventory = event.inventory;
      if (inventoryPanel.classList.contains("open")) renderInventoryTab(activeCat);
      break;

    case "item_offer":
      showItemOfferModal(event.fromPlayer, event.itemName);
      break;

    case "item_offer_declined": {
      const p = allPlayers[event.toPlayer];
      appendSystem(`${p ? `${p.emoji} ${p.name}` : "Le joueur"} a refusé l'objet proposé.`);
      break;
    }

    case "game_over":
      gameFinished = true;
      setThinking(false);
      appendSystem(event.message || "Fin de la partie.");
      document.getElementById("action-input").disabled = true;
      document.querySelector(".action button").disabled = true;
      break;

    case "reset":
      log.innerHTML = "";
      lastRoll.textContent = "";
      playersSection.innerHTML = "";
      allPlayers = {};
      historyContent.innerHTML = "";
      closeInventoryPanel();
      itemOfferModal.hidden = true;
      gameFinished = false;
      setThinking(false);
      document.getElementById("action-input").disabled = false;
      document.querySelector(".action button").disabled = false;
      appendSystem("Partie réinitialisée.");
      break;

    case "error":
      appendEntry({ kind: "error", text: `⚠️ ${event.message}` });
      break;
  }
};

// --- Dés -------------------------------------------------------------------

document.querySelectorAll(".dice button[data-faces]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const faces = parseInt(btn.dataset.faces, 10);
    const value = Math.floor(Math.random() * faces) + 1;
    lastRoll.textContent = `Dernier jet : d${faces} → ${value}`;
    fetch("/roll", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ player: PLAYER_ID, die: `d${faces}`, value }),
    }).catch(() => appendSystem("⚠️ Échec d'envoi du dé."));
  });
});

// --- Envoi d'action --------------------------------------------------------

const form = document.getElementById("action-form");
const input = document.getElementById("action-input");
const submitBtn = form.querySelector("button");

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text) return;

  input.value = "";
  submitBtn.disabled = true;

  try {
    const res = await fetch("/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ player: PLAYER_ID, text }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      appendSystem(`⚠️ ${data.error || "Action refusée."}`);
    }
  } catch {
    appendSystem("⚠️ Impossible d'envoyer l'action.");
  } finally {
    // Ne pas réactiver si le MJ est déjà annoncé comme en train de réfléchir
    // (l'événement SSE gm_thinking a priorité sur ce verrou local).
    if (!gmIsThinking && !gameFinished) submitBtn.disabled = false;
    input.focus();
  }
});

// --- Reset -----------------------------------------------------------------

document.getElementById("reset").addEventListener("click", async () => {
  if (!confirm("Réinitialiser la partie ?")) return;
  await fetch("/admin/reset", { method: "POST" });
});

// --- Panneau historique ----------------------------------------------------

const historyPanel   = document.getElementById("history-panel");
const historyOverlay = document.getElementById("history-overlay");
const historyContent = document.getElementById("history-content");

function openHistoryPanel() {
  historyPanel.classList.add("open");
  historyOverlay.classList.add("visible");
  loadHistory();
}

function closeHistoryPanel() {
  historyPanel.classList.remove("open");
  historyOverlay.classList.remove("visible");
}

document.getElementById("log-toggle").addEventListener("click", openHistoryPanel);
document.getElementById("history-close").addEventListener("click", closeHistoryPanel);
historyOverlay.addEventListener("click", closeHistoryPanel);

// Rafraîchit le contenu du panneau si celui-ci est ouvert.
function maybeRefreshHistory() {
  if (historyPanel.classList.contains("open")) loadHistory();
}

async function loadHistory() {
  try {
    const entries = await fetch("/history").then((r) => r.json());
    renderHistory(entries);
  } catch {
    historyContent.textContent = "Impossible de charger l'historique.";
  }
}

function renderHistory(entries) {
  historyContent.innerHTML = "";

  if (!entries || entries.length === 0) {
    const empty = document.createElement("p");
    empty.className = "history-empty";
    empty.textContent = "Aucun historique pour le moment.";
    historyContent.appendChild(empty);
    return;
  }

  for (const entry of entries) {
    const div = document.createElement("div");

    if (entry.role === "assistant") {
      // Message du MJ : retirer les balises techniques.
      div.className = "history-entry history-gm";
      const label = document.createElement("span");
      label.className = "history-speaker";
      label.textContent = "🎲 MJ";
      const text = document.createElement("span");
      text.className = "history-text";
      text.textContent = stripHistoryTags(entry.content);
      div.appendChild(label);
      div.appendChild(text);
    } else {
      // Message joueur : retirer le pied de page [PV actuels…].
      const content = entry.content.replace(/\n\[PV actuels[^\n]*\n?/g, "").trim();

      // Détecter si c'est un message système (entre crochets).
      if (content.startsWith("[")) {
        div.className = "history-entry history-system";
        div.textContent = content.replace(/^\[|\]$/g, "");
      } else {
        div.className = "history-entry history-player";
        const label = document.createElement("span");
        label.className = "history-speaker";
        // Extraire "NomJoueur (Classe)" avant le " : ".
        const colonIdx = content.indexOf(" : ");
        label.textContent = colonIdx !== -1 ? content.slice(0, colonIdx) : "Joueur";
        const text = document.createElement("span");
        text.className = "history-text";
        text.textContent = colonIdx !== -1 ? content.slice(colonIdx + 3) : content;
        div.appendChild(label);
        div.appendChild(text);
      }
    }

    historyContent.appendChild(div);
  }

  // Faire défiler vers le bas pour voir les entrées les plus récentes.
  historyContent.scrollTop = historyContent.scrollHeight;
}

// Retire les balises techniques des réponses Claude avant affichage.
function stripHistoryTags(text) {
  return text
    .replace(/\[PV:[-\w]+:\d+\]/g, "")
    .replace(/\[JET\s+D20\s+REQUIS[^\]]*\]/gi, "")
    .replace(/\[OBJET:[-\w]+:[-\w]+:\d+\]/g, "")
    .replace(/\[FIN\]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// --- Panneau inventaire ------------------------------------------------------

// Catalogue des objets (chargé une fois au démarrage). openInventoryPanel()
// attend cette promesse avant de rendre, pour éviter d'afficher un inventaire
// vide si le joueur ouvre le panneau avant la fin du chargement du catalogue.
let itemCatalog = {};
const itemCatalogReady = fetch("/api/items")
  .then((r) => r.json())
  .then((data) => {
    itemCatalog = data;
  })
  .catch(() => appendSystem("⚠️ Impossible de charger le catalogue d'objets."));

let activeCat = "arme";

const inventoryPanel = document.getElementById("inventory-panel");
const inventoryOverlay = document.getElementById("inventory-overlay");
const inventoryContent = document.getElementById("inventory-content");

async function openInventoryPanel() {
  inventoryPanel.classList.add("open");
  inventoryOverlay.classList.add("visible");
  await itemCatalogReady;
  renderInventoryTab(activeCat);
}

function closeInventoryPanel() {
  inventoryPanel.classList.remove("open");
  inventoryOverlay.classList.remove("visible");
  closeItemContextMenu();
  hideItemTooltip();
}

document.getElementById("inventory-toggle").addEventListener("click", openInventoryPanel);
document.getElementById("inventory-close").addEventListener("click", closeInventoryPanel);
inventoryOverlay.addEventListener("click", closeInventoryPanel);

document.querySelectorAll(".inventory-tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    activeCat = btn.dataset.cat;
    document.querySelectorAll(".inventory-tab").forEach((b) => b.classList.toggle("active", b === btn));
    renderInventoryTab(activeCat);
  });
});

// Catégories couvertes par chaque onglet (l'onglet "potion-nourriture" regroupe deux catégories).
const TAB_CATEGORIES = {
  arme: ["arme"],
  armure: ["armure"],
  anneau: ["anneau"],
  "potion-nourriture": ["potion", "nourriture"],
  parchemin: ["parchemin"],
};

function renderInventoryTab(cat) {
  closeItemContextMenu();
  hideItemTooltip();
  inventoryContent.innerHTML = "";
  const me = allPlayers[PLAYER_ID];
  const categories = TAB_CATEGORIES[cat] || [cat];
  const instances = (me?.inventory || []).filter((inst) => {
    const item = itemCatalog[inst.itemId];
    return item && categories.includes(item.category);
  });

  if (instances.length === 0) {
    const empty = document.createElement("p");
    empty.className = "inventory-empty";
    empty.textContent = "Rien ici pour le moment.";
    inventoryContent.appendChild(empty);
    return;
  }

  for (const inst of instances) {
    inventoryContent.appendChild(buildInventoryItemRow(inst));
  }
}

// --- Bulle de description au survol -----------------------------------------

const itemTooltip = document.createElement("div");
itemTooltip.className = "item-tooltip";
itemTooltip.hidden = true;
document.body.appendChild(itemTooltip);

const STAT_LABELS = {
  force: "Force",
  dexterite: "Dextérité",
  constitution: "Constitution",
  intelligence: "Intelligence",
  sagesse: "Sagesse",
  charisme: "Charisme",
};

// Construit les lignes d'effet/mécanique propres à la catégorie d'un objet.
function buildItemStatLines(item, inst) {
  const lines = [];
  if (item.category === "arme") {
    lines.push(`Dégâts : ${item.damageAmount} (${item.damageType})`);
  } else if (item.category === "armure") {
    lines.push(`Réduction de dégâts : ${item.damageReduction}`);
  } else if (item.category === "anneau") {
    lines.push(`Effet : ${item.effect}`);
    lines.push(`Activation : ${item.activation}`);
  } else if (item.category === "potion") {
    lines.push(`Effet : ${item.effect}`);
    lines.push(`Durée : ${item.duration}`);
  } else if (item.category === "nourriture") {
    lines.push(`Nourriture : +${item.foodPoints}`);
    lines.push(`Conservation : ${item.shelfLifeDays} jour(s)`);
    if (inst) lines.push(`État : ${inst.state?.cuisine ? "cuisiné" : "cru"}`);
  } else if (item.category === "parchemin") {
    lines.push(`Effet : ${item.effect}`);
    lines.push(`Apprenable : ${item.learnable ? "oui" : "non"}`);
  }
  if (item.statRequirement) {
    const { stat, min } = item.statRequirement;
    lines.push(`Prérequis : ${STAT_LABELS[stat] || stat} ≥ ${min}`);
  }
  lines.push(`Prix : ${item.price} po`);
  return lines;
}

function showItemTooltip(row, item, inst) {
  itemTooltip.innerHTML = "";

  const title = document.createElement("p");
  title.className = "item-tooltip-title";
  title.textContent = `${item.emoji} ${item.name}`;
  itemTooltip.appendChild(title);

  if (item.description) {
    const desc = document.createElement("p");
    desc.className = "item-tooltip-desc";
    desc.textContent = item.description;
    itemTooltip.appendChild(desc);
  }

  const stats = document.createElement("ul");
  stats.className = "item-tooltip-stats";
  for (const line of buildItemStatLines(item, inst)) {
    const li = document.createElement("li");
    li.textContent = line;
    stats.appendChild(li);
  }
  itemTooltip.appendChild(stats);

  itemTooltip.hidden = false;
  const rect = row.getBoundingClientRect();
  itemTooltip.style.top = `${rect.top}px`;
  itemTooltip.style.left = `${rect.right + 8}px`;
}

function hideItemTooltip() {
  itemTooltip.hidden = true;
}

function buildInventoryItemRow(inst) {
  const item = itemCatalog[inst.itemId];
  const row = document.createElement("div");
  row.className = "inventory-item" + (inst.equipped ? " equipped" : "");
  row.dataset.instanceId = inst.instanceId;

  const emoji = document.createElement("span");
  emoji.className = "inventory-item-emoji";
  emoji.textContent = item.emoji || "❔";
  row.appendChild(emoji);

  const name = document.createElement("span");
  name.className = "inventory-item-name";
  name.textContent = item.name;
  row.appendChild(name);

  if (item.stackable && inst.quantity > 1) {
    const qty = document.createElement("span");
    qty.className = "inventory-item-qty";
    qty.textContent = `×${inst.quantity}`;
    row.appendChild(qty);
  }
  if (inst.equipped) {
    const badge = document.createElement("span");
    badge.className = "inventory-item-badge";
    badge.textContent = "équipé";
    row.appendChild(badge);
  } else if (item.category === "nourriture" && inst.state?.cuisine) {
    const badge = document.createElement("span");
    badge.className = "inventory-item-badge";
    badge.textContent = "cuisiné";
    row.appendChild(badge);
  }

  row.addEventListener("click", (e) => {
    hideItemTooltip();
    openItemContextMenu(e, inst, item);
  });
  row.addEventListener("mouseenter", () => showItemTooltip(row, item, inst));
  row.addEventListener("mouseleave", hideItemTooltip);
  return row;
}

// --- Menu contextuel par objet ----------------------------------------------

let currentContextMenu = null;

function closeItemContextMenu() {
  if (currentContextMenu) {
    currentContextMenu.remove();
    currentContextMenu = null;
  }
}

function openItemContextMenu(event, inst, item) {
  closeItemContextMenu();
  const menu = document.createElement("div");
  menu.className = "item-context-menu";

  const me = allPlayers[PLAYER_ID];
  const actions = [];

  if (["arme", "armure", "anneau"].includes(item.category)) {
    if (inst.equipped) {
      actions.push({ label: "Enlever", run: () => postItemAction("/action-unequip", { player: PLAYER_ID, instanceId: inst.instanceId }) });
    } else {
      actions.push({ label: "Équiper", run: () => postItemAction("/action-equip", { player: PLAYER_ID, instanceId: inst.instanceId }) });
    }
  }
  if (item.category === "potion") {
    actions.push({ label: "Boire", run: () => postItemAction("/action-drink", { player: PLAYER_ID, instanceId: inst.instanceId }) });
    actions.push({ label: "Utiliser sur…", keepOpen: true, run: () => showTargetPicker(menu, (toPlayer) => postItemAction("/action-use-on", { fromPlayer: PLAYER_ID, toPlayer, instanceId: inst.instanceId })) });
  }
  if (item.category === "nourriture") {
    actions.push({ label: "Consommer", run: () => postItemAction("/action-consume", { player: PLAYER_ID, instanceId: inst.instanceId }) });
    if (!inst.state?.cuisine) {
      actions.push({ label: "Cuisiner", run: () => postItemAction("/action-cook", { player: PLAYER_ID, instanceId: inst.instanceId }) });
    }
  }
  if (item.category === "parchemin") {
    actions.push({ label: "Utiliser", run: () => postItemAction("/action-scroll-use", { player: PLAYER_ID, instanceId: inst.instanceId }) });
    if (item.learnable && me?.character === "Mage") {
      actions.push({ label: "Apprendre", run: () => postItemAction("/action-scroll-learn", { player: PLAYER_ID, instanceId: inst.instanceId }) });
    }
  }
  if (["arme", "armure", "anneau", "potion", "nourriture", "parchemin"].includes(item.category)) {
    actions.push({ label: "Donner…", keepOpen: true, run: () => showTargetPicker(menu, (toPlayer) => postItemAction("/action-give", { fromPlayer: PLAYER_ID, toPlayer, instanceId: inst.instanceId, quantity: 1 })) });
    actions.push({
      label: "Détruire",
      run: () => {
        if (!confirm(`Détruire ${item.name} ?`)) return;
        postItemAction("/action-destroy", { player: PLAYER_ID, instanceId: inst.instanceId, confirm: true });
      },
    });
  }

  for (const action of actions) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = action.label;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      action.run();
      if (!action.keepOpen) closeItemContextMenu();
    });
    menu.appendChild(btn);
  }

  document.body.appendChild(menu);
  const rect = event.currentTarget.getBoundingClientRect();
  menu.style.top = `${window.scrollY + rect.bottom}px`;
  menu.style.left = `${window.scrollX + rect.left}px`;
  currentContextMenu = menu;

  // Fermer le menu au clic ailleurs.
  setTimeout(() => {
    document.addEventListener("click", closeItemContextMenu, { once: true });
  }, 0);
}

// Affiche un sous-menu listant les autres joueurs connectés comme cibles.
function showTargetPicker(menu, onPick) {
  const existing = menu.querySelector(".item-context-submenu");
  if (existing) existing.remove();

  const submenu = document.createElement("div");
  submenu.className = "item-context-submenu";
  const others = Object.entries(allPlayers).filter(([id]) => id !== PLAYER_ID);

  if (others.length === 0) {
    const p = document.createElement("p");
    p.textContent = "Aucun autre joueur.";
    submenu.appendChild(p);
  } else {
    for (const [id, p] of others) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = `${p.emoji} ${p.name}`;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        onPick(id);
        closeItemContextMenu();
      });
      submenu.appendChild(btn);
    }
  }
  menu.appendChild(submenu);
}

// Envoie une action d'inventaire au serveur, affiche l'erreur éventuelle.
async function postItemAction(url, body) {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      appendSystem(`⚠️ ${data.error || "Action refusée."}`);
    }
  } catch {
    appendSystem("⚠️ Impossible d'envoyer l'action.");
  }
}

// --- Modale de confirmation "Utiliser sur" ----------------------------------

const itemOfferModal = document.getElementById("item-offer-modal");
const itemOfferText = document.getElementById("item-offer-text");

function showItemOfferModal(fromPlayer, itemName) {
  const from = allPlayers[fromPlayer];
  const fromName = from ? `${from.emoji} ${from.name}` : fromPlayer;
  itemOfferText.textContent = `${fromName} veut utiliser ${itemName} sur toi. Accepter ?`;
  itemOfferModal.hidden = false;
}

document.getElementById("item-offer-accept").addEventListener("click", async () => {
  itemOfferModal.hidden = true;
  await postItemAction("/action-use-on/respond", { toPlayer: PLAYER_ID, accept: true });
});

document.getElementById("item-offer-decline").addEventListener("click", async () => {
  itemOfferModal.hidden = true;
  await postItemAction("/action-use-on/respond", { toPlayer: PLAYER_ID, accept: false });
});

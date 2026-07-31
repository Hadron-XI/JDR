// Logique client : SSE, dés, envoi d'actions.

// Récupère l'identifiant du joueur depuis l'URL (ex: /simil → "simil").
const PLAYER_ID = window.location.pathname.split("/").filter(Boolean)[0] || "";

// Stocke les données des joueurs reçues depuis le serveur (snapshot).
let allPlayers = {};

// Vrai une fois la partie terminée (empêche l'indicateur de réactiver l'action).
let gameFinished = false;

// Reflète l'état "le MJ réfléchit" annoncé par le serveur (verrou `processing`).
let gmIsThinking = false;

// Dernier état de combat reçu du serveur (gameState.combat), ou null hors combat.
let combatState = null;

// Système de jeu actif ("leger" ou "dnd5e") — reçu à chaque snapshot, pilote
// les onglets d'inventaire affichés et la visibilité du bouton "Fiche".
let currentSystemId = "leger";

// Repos courts restants avant un repos long (dnd5e uniquement) — compteur de
// partie, reçu à chaque snapshot et après chaque /rest (voir phase 9).
let shortRestsRemaining = 2;

// --- DOM helpers -----------------------------------------------------------

const log = document.getElementById("log");
const lastRoll = document.getElementById("last-roll");
const objectiveEl = document.getElementById("objective");
const playersSection = document.getElementById("players-section");
const gmThinking = document.getElementById("gm-thinking");
const combatStatusEl = document.getElementById("combat-status");

// Vrai si un combat est en cours et que ce n'est pas le tour de ce joueur.
function isOutOfTurn() {
  return !!(combatState && combatState.active && combatState.order[combatState.currentIndex] !== PLAYER_ID);
}

// Vrai si ce joueur est inconscient (0 PV, dnd5e) — il ne peut soumettre
// aucune action, seul le bouton d20 (jet de sauvegarde contre la mort) lui
// est utile, voir appendRollPrompt.
function isDying() {
  return !!allPlayers[PLAYER_ID]?.dying;
}

// Point d'entrée unique pour l'état activé/désactivé du formulaire d'action —
// combine partie terminée, MJ en train d'écrire, tour de combat, et agonie.
function updateActionFormState() {
  const disabled = gameFinished || gmIsThinking || isOutOfTurn() || isDying();
  document.getElementById("action-input").disabled = disabled;
  document.querySelector(".action button").disabled = disabled;
}

// Affiche/masque l'indicateur "le MJ réfléchit" et verrouille l'action pendant ce temps.
function setThinking(thinking) {
  gmIsThinking = thinking;
  gmThinking.hidden = !thinking;
  updateActionFormState();
}

// Construit/rafraîchit le panneau d'ordre d'initiative et de tour actif.
function renderCombat(combat) {
  combatState = combat || null;
  if (!combatState || !combatState.active) {
    combatStatusEl.hidden = true;
    combatStatusEl.innerHTML = "";
    updateActionFormState();
    return;
  }

  combatStatusEl.hidden = false;
  combatStatusEl.innerHTML = "";

  const title = document.createElement("p");
  title.className = "combat-round";
  title.textContent = `⚔️ Combat — Round ${combatState.round}`;
  combatStatusEl.appendChild(title);

  const list = document.createElement("ol");
  list.className = "combat-order";
  for (const p of combatState.participants) {
    const isCurrent = combatState.order[combatState.currentIndex] === p.id;
    const player = p.kind === "player" ? allPlayers[p.id] : null;
    let statusLabel = "";
    if (p.kind === "monster" && p.hp <= 0) statusLabel = " (mort)";
    else if (player && player.alive === false) statusLabel = " (mort)";
    else if (player?.stable) statusLabel = " (stabilisé)";
    else if (player?.dying) statusLabel = " (agonisant)";
    // Effets actifs (états/conditions/buffs, phase 16) — badges courts avec
    // durée restante en rounds, ex. "[Béni:8] [Entravé:2]".
    const effectsLabel = (p.activeEffects || []).length
      ? ` ${p.activeEffects.map((e) => `[${e.label}:${e.roundsRemaining}]`).join(" ")}`
      : "";
    const li = document.createElement("li");
    li.className = "combat-participant" + (isCurrent ? " active" : "") + (p.hp <= 0 ? " down" : "");
    li.textContent = `${isCurrent ? "▶ " : ""}${p.name} — PV ${Math.max(0, p.hp)}/${p.hpMax}${statusLabel}${effectsLabel}${p.id === PLAYER_ID ? " (toi)" : ""}`;
    list.appendChild(li);
  }
  combatStatusEl.appendChild(list);

  updateActionFormState();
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

// Libellé d'affichage d'un joueur — l'emoji n'existe que pour le système léger.
function playerLabel(p) {
  return p && p.emoji ? `${p.emoji} ${p.name}` : p ? p.name : "";
}

// Sous-titre de la carte joueur : nom de classe léger ("Barbare"), ou
// classe/niveau dnd5e faute de nom de classe lisible et d'emoji côté client.
function playerSubtitle(p) {
  if (p.character) return p.character;
  if (p.classId) return `${p.classId.charAt(0).toUpperCase()}${p.classId.slice(1)} — niveau ${p.level ?? 1}`;
  return "";
}

function appendRollPrompt(player, deathSave) {
  const div = document.createElement("div");
  div.className = "roll-prompt" + (deathSave ? " death-save" : "");
  const p = allPlayers[player];
  const who = p ? playerLabel(p) : player;
  div.textContent = deathSave
    ? player === PLAYER_ID
      ? `💀 Tu es inconscient·e — clique sur d20 pour ton jet de sauvegarde contre la mort !`
      : `💀 ${who} est inconscient·e et tente un jet de sauvegarde contre la mort…`
    : player === PLAYER_ID
      ? `🎲 Le MJ te demande un jet de d20 — clique sur d20 !`
      : `🎲 Le MJ attend un jet de d20 de ${who}…`;
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
}

// Construit ou reconstruit les cartes joueurs à partir des données serveur.
// `players` vient toujours d'un broadcast sanitizePlayersForBroadcast côté
// serveur (jamais d'inventaire dedans, privé — voir server.js) : on reporte
// l'inventaire déjà connu localement pour ne pas l'effacer à chaque
// snapshot/hp_update, sans quoi le panneau Inventaire se viderait dès le
// premier échange en combat.
function renderPlayers(players) {
  for (const [id, p] of Object.entries(players)) {
    if (allPlayers[id]?.inventory) p.inventory = allPlayers[id].inventory;
  }
  allPlayers = players;
  playersSection.innerHTML = "";
  for (const [id, p] of Object.entries(players)) {
    playersSection.appendChild(buildPlayerCard(id, p));
  }
  // knownSpells peut avoir changé (montée de niveau) — rafraîchit le
  // sélecteur de sort une fois le catalogue chargé.
  spellCatalogReady.then(populateSpellSelect);
  // Emplacements de Châtiment Divin / Apposition des mains / Conduit Divin :
  // ne dépendent pas du catalogue de sorts, seulement de resources —
  // rafraîchis indépendamment.
  populateSmiteSelect();
  populateLayOnHandsSelect();
  populateChannelDivinityCheckbox();
  populateHideBonusActionCheckbox();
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

  const avatar = p.portraitUrl
    ? `<img class="player-portrait" src="${p.portraitUrl}" alt="">`
    : `<span class="emoji">${p.emoji || ""}</span>`;

  card.innerHTML = `
    <header>
      ${avatar}
      <div>
        <h2>${p.name}</h2>
        <p class="class">${playerSubtitle(p)}</p>
      </div>
    </header>
    <div class="hp">
      <div class="hp-bar"><div class="hp-fill" id="hp-fill-${id}"></div></div>
      <span id="hp-text-${id}">${p.hp} / ${p.maxHp}</span>
    </div>
    <div id="status-badge-${id}">${statusBadge(p)}</div>
    ${stats}
  `;
  return card;
}

function updateHP(players) {
  for (const [id, p] of Object.entries(players)) {
    // Remplace l'entrée complète (pas seulement hp/alive/dying/stable) —
    // resources/knownSpells/subclass/abilityScores/feats/pendingLevelUp
    // doivent aussi rester à jour après une action, un repos ou une montée
    // de niveau, pas seulement au prochain snapshot complet. `players` ne
    // contient jamais l'inventaire (sanitizePlayersForBroadcast, privé côté
    // serveur) — on le reporte pour ne pas l'effacer à chaque hp_update.
    if (allPlayers[id]?.inventory) p.inventory = allPlayers[id].inventory;
    allPlayers[id] = p;
    const text = document.getElementById(`hp-text-${id}`);
    const fill = document.getElementById(`hp-fill-${id}`);
    if (text) text.textContent = `${p.hp} / ${p.maxHp}`;
    if (fill) {
      const pct = Math.max(0, (p.hp / p.maxHp) * 100);
      fill.style.width = `${pct}%`;
      fill.classList.toggle("low", pct < 35);
    }
    const badge = document.getElementById(`status-badge-${id}`);
    if (badge) badge.innerHTML = statusBadge(p);
  }
  // Les emplacements de Châtiment Divin / Apposition des mains / Conduit
  // Divin ne sont peuplés qu'au snapshot initial (renderPlayers) sans ce
  // rafraîchissement — un joueur qui dépense sa réserve verrait le pool
  // correctement décompté côté serveur (voir server.js POST /action) mais un
  // sélecteur figé sur son état de connexion, laissant croire à tort que la
  // ressource n'est jamais consommée.
  populateSmiteSelect();
  populateLayOnHandsSelect();
  populateChannelDivinityCheckbox();
  populateHideBonusActionCheckbox();
  updateActionFormState();
}

// Badge d'état vital affiché sur la carte joueur (mort/stabilisé/agonisant),
// vide en temps normal.
function statusBadge(p) {
  if (p.alive === false) return `<span class="status-badge dead">💀 mort</span>`;
  if (p.stable) return `<span class="status-badge stable">😵 stabilisé</span>`;
  if (p.dying) return `<span class="status-badge dying">☠️ agonisant</span>`;
  return "";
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
      if (event.systemId && event.systemId !== currentSystemId) {
        currentSystemId = event.systemId;
        buildInventoryTabs(currentSystemId);
      }
      document.getElementById("sheet-toggle").hidden = currentSystemId !== "dnd5e";
      document.getElementById("rest-short").hidden = currentSystemId !== "dnd5e";
      document.getElementById("rest-long").hidden = currentSystemId !== "dnd5e";
      shortRestsRemaining = event.shortRestsRemaining ?? 2;
      updateRestButtons();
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
        document.title = `${playerLabel(me)} — ${title}`;
        document.getElementById("who").textContent = `Tu es ${playerLabel(me)}.`;
      }
      if (event.started) appendSystem("Partie déjà en cours.");
      else if (event.configured) appendSystem("En attente des autres joueurs…");
      else appendSystem("En attente de la configuration par l'administrateur…");
      gameFinished = !!event.finished;
      renderCombat(event.combat);
      setThinking(!!event.thinking);
      if (sheetPanel.classList.contains("open")) renderSheet();
      syncLevelUpModal();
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
        speaker: p ? playerLabel(p) : event.player,
        text: event.text,
        color: p?.color,
      });
      break;
    }

    case "dice_roll": {
      const p = allPlayers[event.player];
      const who = p ? playerLabel(p) : event.player;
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
      if (event.shortRestsRemaining !== undefined) {
        shortRestsRemaining = event.shortRestsRemaining;
        updateRestButtons();
      }
      if (sheetPanel.classList.contains("open")) renderSheet();
      syncLevelUpModal();
      break;

    case "level_up_available":
      if (event.player === PLAYER_ID) {
        openLevelUpModal(event);
      } else {
        const p = allPlayers[event.player];
        appendSystem(`${p ? playerLabel(p) : event.player} peut monter de niveau.`);
      }
      break;

    case "level_up_resolved": {
      if (event.player === PLAYER_ID) levelUpModal.hidden = true;
      const p = allPlayers[event.player];
      appendSystem(`${p ? playerLabel(p) : event.player} passe au niveau ${event.level} !`);
      break;
    }

    case "roll_requested":
      appendRollPrompt(event.player, !!event.deathSave);
      break;

    case "gm_thinking":
      setThinking(!!event.thinking);
      break;

    case "combat_update":
      renderCombat(event.combat);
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
      appendSystem(`${p ? playerLabel(p) : "Le joueur"} a refusé l'objet proposé.`);
      break;
    }

    case "game_over":
      gameFinished = true;
      appendSystem(event.message || "Fin de la partie.");
      setThinking(false);
      break;

    case "reset":
      log.innerHTML = "";
      lastRoll.textContent = "";
      playersSection.innerHTML = "";
      allPlayers = {};
      historyContent.innerHTML = "";
      closeInventoryPanel();
      closeSheetPanel();
      sheetContent.innerHTML = "";
      document.getElementById("sheet-toggle").hidden = true;
      document.getElementById("rest-short").hidden = true;
      document.getElementById("rest-long").hidden = true;
      shortRestsRemaining = 2;
      currentSystemId = "leger";
      itemOfferModal.hidden = true;
      levelUpModal.hidden = true;
      currentLevelUpPending = null;
      gameFinished = false;
      renderCombat(null);
      setThinking(false);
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

  const spellId = spellSelect.value || undefined;
  const selectedSpell = spellId ? spellCatalog[spellId] : null;
  // Un cantrip n'a pas d'emplacement à envoyer (slotSelect est désactivé et
  // vide pour lui, voir updateSlotSelect) — seul un sort de niveau ≥ 1 en a un.
  const slotLevel = selectedSpell && selectedSpell.level >= 1 ? parseInt(slotSelect.value, 10) : undefined;
  // Châtiment Divin / Apposition des mains / Conduit Divin : mutuellement
  // exclusifs entre eux et avec spellId (déjà désélectionnés côté UI, voir
  // clearStructuredActionFields — garde défensive ici, cohérente avec le rejet
  // serveur de toute combinaison).
  const smiteSlotLevel = !spellId && smiteSelect.value ? parseInt(smiteSelect.value, 10) : undefined;
  const lohTargetId = !spellId && !smiteSlotLevel && lohTargetSelect.value ? lohTargetSelect.value : undefined;
  const lohAmount = lohTargetId && lohAmountInput.value ? parseInt(lohAmountInput.value, 10) : undefined;
  const layOnHands = lohTargetId && lohAmount ? { targetId: lohTargetId, amount: lohAmount } : undefined;
  const channelDivinity =
    !spellId && !smiteSlotLevel && !layOnHands && channelDivinityCheck.checked ? true : undefined;
  // Action bonus (phase 21) : indépendante du groupe mutuellement exclusif
  // ci-dessus, peut se combiner avec n'importe laquelle d'entre elles.
  const bonusAction = hideBonusActionCheck.checked ? { id: "hide" } : undefined;

  input.value = "";
  submitBtn.disabled = true;

  try {
    const res = await fetch("/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ player: PLAYER_ID, text, spellId, slotLevel, smiteSlotLevel, layOnHands, channelDivinity, bonusAction }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      appendSystem(`⚠️ ${data.error || "Action refusée."}`);
    } else {
      spellSelect.value = "";
      updateSlotSelect();
      smiteSelect.value = "";
      lohTargetSelect.value = "";
      lohAmountInput.value = "";
      channelDivinityCheck.checked = false;
      hideBonusActionCheck.checked = false;
    }
  } catch {
    appendSystem("⚠️ Impossible d'envoyer l'action.");
  } finally {
    // Ne pas réactiver si le MJ est déjà annoncé comme en train de réfléchir,
    // si la partie est finie, ou si le tour est déjà passé à quelqu'un
    // d'autre (combat) — les événements SSE correspondants ont priorité sur
    // ce verrou local.
    if (!gmIsThinking && !gameFinished && !isOutOfTurn()) submitBtn.disabled = false;
    input.focus();
  }
});

// --- Repos (dnd5e uniquement, phase 9) --------------------------------------

function updateRestButtons() {
  const shortBtn = document.getElementById("rest-short");
  shortBtn.textContent = `🏕️ Repos court (${shortRestsRemaining})`;
  shortBtn.disabled = shortRestsRemaining <= 0;
}

async function triggerRest(type) {
  const btn = document.getElementById(type === "short" ? "rest-short" : "rest-long");
  btn.disabled = true;
  try {
    const res = await fetch("/rest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ player: PLAYER_ID, type }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      appendSystem(`⚠️ ${data.error || "Repos refusé."}`);
    }
  } catch {
    appendSystem("⚠️ Impossible de déclencher le repos.");
  } finally {
    // Repos long : jamais désactivé durablement côté client (le serveur
    // reste seul juge — combat en cours, etc. — via le message d'erreur
    // affiché ci-dessus) ; repos court : redérivé du compteur.
    document.getElementById("rest-long").disabled = false;
    updateRestButtons();
  }
}

document.getElementById("rest-short").addEventListener("click", () => triggerRest("short"));
document.getElementById("rest-long").addEventListener("click", () => triggerRest("long"));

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
  closeSheetPanel(); // même côté (droite) — un seul panneau ouvert à la fois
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

// --- Panneau fiche de personnage (dnd5e) ------------------------------------

const sheetPanel   = document.getElementById("sheet-panel");
const sheetOverlay = document.getElementById("sheet-overlay");
const sheetContent = document.getElementById("sheet-content");

function openSheetPanel() {
  closeHistoryPanel(); // même côté (droite) — un seul panneau ouvert à la fois
  sheetPanel.classList.add("open");
  sheetOverlay.classList.add("visible");
  renderSheet();
}

function closeSheetPanel() {
  sheetPanel.classList.remove("open");
  sheetOverlay.classList.remove("visible");
}

document.getElementById("sheet-toggle").addEventListener("click", openSheetPanel);
document.getElementById("sheet-close").addEventListener("click", closeSheetPanel);
sheetOverlay.addEventListener("click", closeSheetPanel);

// Modificateur de caractéristique 5E (identique à rules-engine.js#abilityModifier,
// dupliqué ici car le client n'a pas accès aux modules serveur).
function abilityModifier(score) {
  return Math.floor((score - 10) / 2);
}

function fmtModifier(mod) {
  return mod >= 0 ? `+${mod}` : `${mod}`;
}

const DND5E_ABILITY_LABELS = {
  str: "Force", dex: "Dextérité", con: "Constitution",
  int: "Intelligence", wis: "Sagesse", cha: "Charisme",
};

// Bonus de maîtrise par niveau (table PHB), doublon d'affichage de
// dnd5eRules.proficiencyBonus (systems/dnd5e/rules-engine.js) — inutile
// d'exposer une route dédiée pour une simple table de paliers.
function dnd5eProficiencyBonus(level) {
  return 2 + Math.floor((Math.max(1, level) - 1) / 4);
}

// Liste des 18 compétences SRD et leur caractéristique associée (voir
// systems/dnd5e/data/skills.json). Le bonus de maîtrise n'est ajouté que si
// la compétence figure dans me.skillProficiencies (phase 4/5, éditeur de
// création + moteur de jets de compétence) — un personnage préconstruit/importé
// sans ce champ reste affiché avec le seul modificateur de caractéristique.
const DND5E_SKILLS = [
  { id: "athletics", name: "Athlétisme", ability: "str" },
  { id: "acrobatics", name: "Acrobaties", ability: "dex" },
  { id: "sleight-of-hand", name: "Escamotage", ability: "dex" },
  { id: "stealth", name: "Discrétion", ability: "dex" },
  { id: "arcana", name: "Arcanes", ability: "int" },
  { id: "history", name: "Histoire", ability: "int" },
  { id: "investigation", name: "Investigation", ability: "int" },
  { id: "nature", name: "Nature", ability: "int" },
  { id: "religion", name: "Religion", ability: "int" },
  { id: "animal-handling", name: "Dressage", ability: "wis" },
  { id: "insight", name: "Intuition", ability: "wis" },
  { id: "medicine", name: "Médecine", ability: "wis" },
  { id: "perception", name: "Perception", ability: "wis" },
  { id: "survival", name: "Survie", ability: "wis" },
  { id: "deception", name: "Tromperie", ability: "cha" },
  { id: "intimidation", name: "Intimidation", ability: "cha" },
  { id: "performance", name: "Représentation", ability: "cha" },
  { id: "persuasion", name: "Persuasion", ability: "cha" },
];

function renderSheet() {
  sheetContent.innerHTML = "";
  const me = allPlayers[PLAYER_ID];

  if (!me || !me.abilityScores) {
    const empty = document.createElement("p");
    empty.className = "sheet-empty";
    empty.textContent = "Fiche indisponible.";
    sheetContent.appendChild(empty);
    return;
  }

  const head = document.createElement("div");
  head.className = "sheet-block";
  const portrait = me.portraitUrl ? `<img class="sheet-portrait" src="${me.portraitUrl}" alt="">` : "";
  head.innerHTML = `${portrait}<h3>${me.name}</h3><p class="sheet-sub">${playerSubtitle(me)}</p>`;
  sheetContent.appendChild(head);

  // Montée de niveau (dnd5e) : point d'entrée manuel vers le modal déjà
  // existant (openLevelUpModal), qui ne s'ouvrait jusqu'ici qu'au
  // déclenchement automatique de l'évènement SSE level_up_available ou à la
  // reconnexion (syncLevelUpModal) — jamais à la demande depuis la fiche.
  const levelBlock = document.createElement("div");
  levelBlock.className = "sheet-block";
  if (me.pendingLevelUp) {
    levelBlock.innerHTML = `<button type="button" class="sheet-levelup-btn">⬆️ Montée de niveau disponible (niveau ${me.pendingLevelUp.toLevel})</button>`;
    levelBlock.querySelector("button").addEventListener("click", () => openLevelUpModal(me.pendingLevelUp));
  } else if (me.level) {
    levelBlock.innerHTML = `<p class="sheet-sub">Niveau ${me.level}</p>`;
  }
  if (levelBlock.innerHTML) sheetContent.appendChild(levelBlock);

  const hpBlock = document.createElement("div");
  hpBlock.className = "sheet-block";
  hpBlock.innerHTML = `<h4>Points de vie</h4><p>${Math.max(0, me.hp)} / ${me.maxHp}</p>`;
  sheetContent.appendChild(hpBlock);

  const abilBlock = document.createElement("div");
  abilBlock.className = "sheet-block";
  abilBlock.innerHTML = "<h4>Caractéristiques</h4>";
  const abilList = document.createElement("ul");
  abilList.className = "sheet-abilities";
  for (const key of ["str", "dex", "con", "int", "wis", "cha"]) {
    const score = me.abilityScores[key];
    const li = document.createElement("li");
    li.innerHTML = `<span>${DND5E_ABILITY_LABELS[key]}</span><b>${score} (${fmtModifier(abilityModifier(score))})</b>`;
    abilList.appendChild(li);
  }
  abilBlock.appendChild(abilList);
  sheetContent.appendChild(abilBlock);

  const skillBlock = document.createElement("div");
  skillBlock.className = "sheet-block";
  skillBlock.innerHTML = "<h4>Compétences</h4>";
  const skillList = document.createElement("ul");
  skillList.className = "sheet-skills";
  for (const skill of DND5E_SKILLS) {
    const score = me.abilityScores[skill.ability];
    const proficient = (me.skillProficiencies || []).includes(skill.id);
    const modifier = abilityModifier(score) + (proficient ? dnd5eProficiencyBonus(me.level) : 0);
    const li = document.createElement("li");
    li.innerHTML = `<span>${proficient ? "● " : ""}${skill.name} <i>(${DND5E_ABILITY_LABELS[skill.ability]})</i></span><b>${fmtModifier(modifier)}</b>`;
    skillList.appendChild(li);
  }
  skillBlock.appendChild(skillList);
  sheetContent.appendChild(skillBlock);

  // --- Ressources de classe (Rage, Ki, Conduit Divin...) — hors emplacements
  // de sorts, et uniquement les entrées débloquées (max > 0 : les ressources
  // non encore débloquées existent déjà dans `resources` à max: 0 dès la
  // création du personnage, voir systems/dnd5e/resources.js).
  const resourceEntries = Object.entries(me.resources || {}).filter(
    ([key, r]) => !key.startsWith("spellSlot") && r.max > 0,
  );
  if (resourceEntries.length > 0) {
    const resBlock = document.createElement("div");
    resBlock.className = "sheet-block";
    resBlock.innerHTML = "<h4>Ressources</h4>";
    const list = document.createElement("ul");
    list.className = "sheet-resources";
    for (const [, r] of resourceEntries) {
      const li = document.createElement("li");
      li.innerHTML = `
        <div class="resource-row"><span>${r.label}</span><b>${r.current} / ${r.max}</b></div>
        <div class="resource-bar"><div class="resource-fill" style="width:${Math.min(100, Math.max(0, (r.current / r.max) * 100))}%"></div></div>
      `;
      list.appendChild(li);
    }
    resBlock.appendChild(list);
    sheetContent.appendChild(resBlock);
  }

  // --- Sorts : emplacements par niveau (max > 0 uniquement) + sorts connus
  // groupés par niveau sous chaque jauge, cantrips à part sans jauge.
  const spellSlotEntries = Object.entries(me.resources || {})
    .filter(([key, r]) => key.startsWith("spellSlot") && r.max > 0)
    .sort((a, b) => parseInt(a[0].slice(9), 10) - parseInt(b[0].slice(9), 10));
  const knownSpells = knownSpellsSorted();
  const cantrips = knownSpells.filter((s) => s.level === 0);

  if (spellSlotEntries.length > 0 || cantrips.length > 0) {
    const spellBlock = document.createElement("div");
    spellBlock.className = "sheet-block";
    spellBlock.innerHTML = "<h4>Sorts</h4>";
    const list = document.createElement("ul");
    list.className = "sheet-spells";
    for (const [key, r] of spellSlotEntries) {
      const tier = parseInt(key.slice(9), 10);
      const li = document.createElement("li");
      li.innerHTML = `
        <div class="resource-row"><span>${r.label}</span><b>${r.current} / ${r.max}</b></div>
        <div class="resource-bar"><div class="resource-fill" style="width:${Math.min(100, Math.max(0, (r.current / r.max) * 100))}%"></div></div>
      `;
      list.appendChild(li);
      const namesAtTier = knownSpells.filter((s) => s.level === tier).map((s) => s.name);
      if (namesAtTier.length > 0) {
        const namesLi = document.createElement("li");
        namesLi.className = "sheet-spell-names";
        namesLi.textContent = namesAtTier.join(", ");
        list.appendChild(namesLi);
      }
    }
    if (cantrips.length > 0) {
      const li = document.createElement("li");
      li.innerHTML = `<div class="resource-row"><span>Sorts mineurs</span></div>`;
      list.appendChild(li);
      const namesLi = document.createElement("li");
      namesLi.className = "sheet-spell-names";
      namesLi.textContent = cantrips.map((s) => s.name).join(", ");
      list.appendChild(namesLi);
    }
    spellBlock.appendChild(list);
    sheetContent.appendChild(spellBlock);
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

// Catalogue des objets courant. Dépend du système de jeu actif
// (gameState.systemId côté serveur) — rechargé par buildInventoryTabs()
// chaque fois que currentSystemId change (voir le handler "snapshot").
let itemCatalog = {};
let itemCatalogReady = loadItemCatalog();

function loadItemCatalog() {
  return fetch("/api/items")
    .then((r) => r.json())
    .then((data) => {
      itemCatalog = data;
    })
    .catch(() => appendSystem("⚠️ Impossible de charger le catalogue d'objets."));
}

// --- Sélecteur de sort (phase 7) --------------------------------------------
// Catalogue chargé une fois au démarrage, sur le même modèle qu'itemCatalog
// ci-dessus — vide côté serveur en système léger (/api/spells).
let spellCatalog = {};
let spellCatalogReady = loadSpellCatalog();

function loadSpellCatalog() {
  return fetch("/api/spells")
    .then((r) => r.json())
    .then((data) => {
      spellCatalog = data;
    })
    .catch(() => {});
}

const spellSelect = document.getElementById("spell-select");
const slotSelect = document.getElementById("spell-slot-select");

// Sorts connus du joueur courant, résolus dans le catalogue et triés par
// niveau (cantrips inclus, niveau 0) — logique commune au sélecteur d'action
// ci-dessous (qui filtre niveau ≥ 1) et à la fiche de personnage (phase 8,
// tous niveaux).
function knownSpellsSorted() {
  const me = allPlayers[PLAYER_ID];
  const known = me?.knownSpells || [];
  // Sorts à volonté accordés par une invocation occulte (Occultiste, phase
  // 19, ex. Armure des ombres -> Mage Armor) : pas dans knownSpells (le
  // serveur les contourne aussi, voir server.js#atWillSpellsFor), mais
  // doivent apparaître ici pour pouvoir être sélectionnés/affichés.
  const atWill = (me?.invocations || [])
    .map((id) => invocationCatalog[id]?.effect)
    .filter((effect) => effect?.type === "at-will-spell")
    .map((effect) => effect.spellId);
  const ids = [...new Set([...known, ...atWill])];
  return ids
    .map((id) => spellCatalog[id])
    .filter(Boolean)
    .sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));
}

// Reconstruit la liste des sorts connus du joueur courant, cantrips inclus —
// un cantrip (niveau 0) ne consomme aucun emplacement, mais doit quand même
// pouvoir être sélectionné ici pour que le serveur reçoive son `spellId` et
// résolve l'attaque/la sauvegarde avec les caractéristiques du sort (voir
// server.js POST /action, branche `spell.level === 0`) plutôt que de retomber
// sur l'arme équipée faute de sort sélectionné.
function populateSpellSelect() {
  spellSelect.innerHTML = '<option value="">— Aucun sort —</option>';
  knownSpellsSorted().forEach((spell) => {
    const opt = document.createElement("option");
    opt.value = spell.index;
    opt.textContent = spell.level === 0 ? `${spell.name} (mineur)` : `${spell.name} (niv. ${spell.level})`;
    spellSelect.appendChild(opt);
  });
  updateSlotSelect();
}

// Niveaux d'emplacement proposés pour le sort sélectionné : de son niveau de
// base à 9 (surclassement autorisé), sans filtrer sur les emplacements
// réellement possédés — le serveur reste seul juge de la disponibilité
// (affichage des emplacements restants hors périmètre, voir phase 8). Un
// cantrip (niveau 0) ne consomme aucun emplacement : le sélecteur reste
// désactivé, aucune option de niveau à choisir.
function updateSlotSelect() {
  const spell = spellCatalog[spellSelect.value];
  slotSelect.innerHTML = "";
  slotSelect.disabled = !spell || spell.level === 0;
  if (!spell || spell.level === 0) return;
  for (let n = spell.level; n <= 9; n++) {
    const opt = document.createElement("option");
    opt.value = n;
    opt.textContent = `Niveau ${n}`;
    slotSelect.appendChild(opt);
  }
}

spellSelect.addEventListener("change", updateSlotSelect);
spellCatalogReady.then(populateSpellSelect);

// --- Châtiment Divin (Paladin, phase 13) ------------------------------------
// Pas un sort : une décision prise sur une attaque à l'arme, en dépensant un
// emplacement pour des dégâts radiants bonus (voir server.js POST /action,
// paramètre `smiteSlotLevel`, mutuellement exclusif avec `spellId`). Sélecteur
// à part, visible uniquement pour un Paladin, plutôt qu'une entrée du
// sélecteur de sort ci-dessus.
const smiteSelect = document.getElementById("smite-select");

// Reconstruit les emplacements proposés pour le Châtiment Divin — mêmes
// paliers que la fiche de personnage (max > 0 : emplacements débloqués au
// niveau du joueur), sans filtrer sur le nombre restant, comme le sélecteur
// de sort (le serveur reste seul juge de la disponibilité réelle).
function populateSmiteSelect() {
  const me = allPlayers[PLAYER_ID];
  const isPaladin = me?.classId === "paladin";
  smiteSelect.hidden = !isPaladin;
  smiteSelect.innerHTML = '<option value="">— Châtiment Divin —</option>';
  if (!isPaladin) return;
  Object.entries(me.resources || {})
    .filter(([key, r]) => key.startsWith("spellSlot") && r.max > 0)
    .sort((a, b) => parseInt(a[0].slice(9), 10) - parseInt(b[0].slice(9), 10))
    .forEach(([key, r]) => {
      const tier = parseInt(key.slice(9), 10);
      const opt = document.createElement("option");
      opt.value = tier;
      opt.textContent = `Châtiment Divin — emplacement niv. ${tier} (${r.current}/${r.max})`;
      smiteSelect.appendChild(opt);
    });
}

// --- Apposition des mains (Paladin, phase 14) -------------------------------
// Pas un sort : un soin déterministe appliqué par le serveur avant même
// d'appeler le MJ (voir server.js POST /action, paramètre `layOnHands`,
// mutuellement exclusif avec spellId/smiteSlotLevel/channelDivinity).
const lohTargetSelect = document.getElementById("loh-target-select");
const lohAmountInput = document.getElementById("loh-amount-input");

// Reconstruit la liste des cibles possibles (soi-même + alliés vivants) et
// plafonne l'input de montant sur la réserve actuelle — le serveur reste seul
// juge de la validité réelle au moment de l'envoi (course d'affichage possible,
// comme pour populateSmiteSelect).
function populateLayOnHandsSelect() {
  const me = allPlayers[PLAYER_ID];
  const isPaladin = me?.classId === "paladin";
  lohTargetSelect.hidden = !isPaladin;
  lohAmountInput.hidden = !isPaladin;
  if (!isPaladin) return;
  const pool = me.resources?.layOnHands;
  lohTargetSelect.innerHTML = '<option value="">— Apposition des mains —</option>';
  Object.entries(allPlayers)
    .filter(([, p]) => p.alive)
    .forEach(([id, p]) => {
      const opt = document.createElement("option");
      opt.value = id;
      opt.textContent = id === PLAYER_ID ? `${p.name} (soi-même)` : p.name;
      lohTargetSelect.appendChild(opt);
    });
  lohAmountInput.max = pool?.current || 0;
  lohAmountInput.title = `Apposition des mains — PV à restaurer (${pool?.current ?? 0}/${pool?.max ?? 0} restants)`;
}

// --- Conduit Divin (Clerc, phase 14) ----------------------------------------
// Décompte de charge seul pour l'instant — l'effet de jeu réel (Renvoi des
// morts-vivants) est laissé à la phase 16 (voir server.js POST /action,
// paramètre `channelDivinity: true`).
const channelDivinityLabel = document.getElementById("channel-divinity-label");
const channelDivinityCheck = document.getElementById("channel-divinity-check");

function populateChannelDivinityCheckbox() {
  const me = allPlayers[PLAYER_ID];
  const isCleric = me?.classId === "cleric";
  channelDivinityLabel.hidden = !isCleric;
  if (!isCleric) return;
  const pool = me.resources?.channelDivinity;
  channelDivinityCheck.disabled = !pool || pool.current <= 0;
  channelDivinityLabel.title = `Conduit Divin (${pool?.current ?? 0}/${pool?.max ?? 0} charges restantes)`;
}

// --- Action rusée — Se cacher (Voleur, phase 21, fondation économie d'action
// bonus) --------------------------------------------------------------------
// Emplacement d'action bonus indépendant de l'action principale (spellId/
// smiteSlotLevel/layOnHands/channelDivinity ci-dessus) — peut se cocher en
// plus de n'importe laquelle d'entre elles, pas seulement à la place.
const hideBonusActionLabel = document.getElementById("hide-bonus-action-label");
const hideBonusActionCheck = document.getElementById("hide-bonus-action-check");

function populateHideBonusActionCheckbox() {
  const me = allPlayers[PLAYER_ID];
  const isEligibleRogue = me?.classId === "rogue" && (me?.level ?? 1) >= 2;
  hideBonusActionLabel.hidden = !isEligibleRogue;
}

// Un seul champ d'action structurée à la fois (sort / Châtiment Divin /
// Apposition des mains / Conduit Divin) — imposé aussi côté serveur, ces
// listeners ne sont qu'un confort d'UX qui évite un rejet 400 évitable.
function clearStructuredActionFields(except) {
  if (except !== "spell") {
    spellSelect.value = "";
    updateSlotSelect();
  }
  if (except !== "smite") smiteSelect.value = "";
  if (except !== "loh") {
    lohTargetSelect.value = "";
    lohAmountInput.value = "";
  }
  if (except !== "channelDivinity") channelDivinityCheck.checked = false;
}
spellSelect.addEventListener("change", () => {
  if (spellSelect.value) clearStructuredActionFields("spell");
});
smiteSelect.addEventListener("change", () => {
  if (smiteSelect.value) {
    clearStructuredActionFields("smite");
    updateSlotSelect();
  }
});
lohTargetSelect.addEventListener("change", () => {
  if (lohTargetSelect.value) clearStructuredActionFields("loh");
});
channelDivinityCheck.addEventListener("change", () => {
  if (channelDivinityCheck.checked) clearStructuredActionFields("channelDivinity");
});

// --- Montée de niveau (phase 10) --------------------------------------------

let featCatalog = {};
let featCatalogReady = fetch("/api/feats")
  .then((r) => r.json())
  .then((d) => {
    featCatalog = d;
  })
  .catch(() => {});

// Invocations occultes (Occultiste, phase 19).
let invocationCatalog = {};
let invocationCatalogReady = fetch("/api/invocations")
  .then((r) => r.json())
  .then((d) => {
    invocationCatalog = d;
    populateSpellSelect(); // sorts à volonté (ex. Mage Armor) à intégrer une fois le catalogue chargé
  })
  .catch(() => {});

const levelUpModal = document.getElementById("level-up-modal");
const levelUpTitle = document.getElementById("level-up-title");
const levelUpForm = document.getElementById("level-up-form");
const levelUpContent = document.getElementById("level-up-content");
const levelUpError = document.getElementById("level-up-error");

let currentLevelUpPending = null;
let luRolledHpValue = null;

// Sorts connus compatibles classe, niveau ≥ 1 (cantrips hors périmètre du
// système d'emplacements, voir phase 7), pas déjà appris — réutilisé pour la
// liste de nouveaux sorts et pour le sort de remplacement.
function eligibleSpellsForLevelUp(me) {
  return Object.values(spellCatalog)
    .filter(
      (s) =>
        s.level >= 1 &&
        !(me.knownSpells || []).includes(s.index) &&
        s.classes?.some((c) => c.index === me.classId),
    )
    .sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));
}

// Sorts de niveau EXACT compatibles Occultiste pour un palier d'Arcanum
// mystique (phase 18) — contrairement à eligibleSpellsForLevelUp ci-dessus,
// pas de plage de niveaux : un Arcanum de niveau 7 ne propose que des sorts
// de niveau 7.
function eligibleArcanumSpells(tier) {
  const me = allPlayers[PLAYER_ID];
  return Object.values(spellCatalog)
    .filter(
      (s) =>
        s.level === tier &&
        !(me.knownSpells || []).includes(s.index) &&
        s.classes?.some((c) => c.index === "warlock"),
    )
    .sort((a, b) => a.name.localeCompare(b.name));
}

function openLevelUpModal(pending) {
  currentLevelUpPending = pending;
  luRolledHpValue = null;
  levelUpError.textContent = "";
  levelUpTitle.textContent = `Montée de niveau — niveau ${pending.toLevel}`;
  levelUpContent.innerHTML = "";
  const me = allPlayers[PLAYER_ID];
  if (!me) return;

  // Points de vie.
  const hpSection = document.createElement("section");
  hpSection.className = "level-up-section";
  hpSection.innerHTML = `
    <h4>Points de vie (dé de vie : d${pending.hitDie})</h4>
    <label><input type="radio" name="lu-hp-choice" value="fixed" checked> Fixe (+${pending.fixedHpGain})</label>
    <label><input type="radio" name="lu-hp-choice" value="rolled"> Lancer le dé</label>
    <span id="lu-hp-roll-controls" hidden>
      <button type="button" id="lu-hp-roll-btn">🎲 Lancer d${pending.hitDie}</button>
      <span id="lu-hp-roll-result"></span>
    </span>
  `;
  levelUpContent.appendChild(hpSection);
  hpSection.querySelectorAll('input[name="lu-hp-choice"]').forEach((r) => {
    r.addEventListener("change", () => {
      hpSection.querySelector("#lu-hp-roll-controls").hidden =
        hpSection.querySelector('input[name="lu-hp-choice"]:checked').value !== "rolled";
    });
  });
  hpSection.querySelector("#lu-hp-roll-btn").addEventListener("click", () => {
    luRolledHpValue = 1 + Math.floor(Math.random() * pending.hitDie);
    hpSection.querySelector("#lu-hp-roll-result").textContent = `→ ${luRolledHpValue}`;
  });

  // Sous-classe.
  if (pending.subclassChoiceRequired) {
    const sec = document.createElement("section");
    sec.className = "level-up-section";
    sec.innerHTML = "<h4>Sous-classe</h4>";
    const select = document.createElement("select");
    select.id = "lu-subclass-select";
    for (const sub of pending.availableSubclasses || []) {
      const opt = document.createElement("option");
      opt.value = sub.index;
      opt.textContent = sub.name;
      select.appendChild(opt);
    }
    sec.appendChild(select);
    levelUpContent.appendChild(sec);
  }

  // Nouveaux sorts (nombre exact).
  if (pending.spellChoiceRequired) {
    const eligible = eligibleSpellsForLevelUp(me);
    const sec = document.createElement("section");
    sec.className = "level-up-section";
    sec.innerHTML = `<h4>Nouveaux sorts (<span id="lu-spells-count">0</span> / ${pending.spellsToLearn})</h4>`;
    const list = document.createElement("div");
    list.id = "lu-spells-list";
    list.className = "level-up-checklist";
    for (const s of eligible) {
      const label = document.createElement("label");
      label.innerHTML = `<input type="checkbox" value="${s.index}"> ${s.name} (niv. ${s.level})`;
      list.appendChild(label);
    }
    list.addEventListener("change", () => {
      const count = list.querySelectorAll('input[type="checkbox"]:checked').length;
      sec.querySelector("#lu-spells-count").textContent = String(count);
    });
    sec.appendChild(list);
    levelUpContent.appendChild(sec);
  }

  // Arcanums mystiques (Occultiste, phase 18) : un sort de niveau EXACT par
  // palier débloqué (6-9) — distinct du choix de sorts normal ci-dessus, qui
  // ne couvre jamais ces niveaux (le Pact Magic plafonne à l'emplacement 5).
  if (pending.arcanumChoiceRequired) {
    const sec = document.createElement("section");
    sec.className = "level-up-section";
    sec.innerHTML = "<h4>Arcanum(s) mystique(s)</h4>";
    for (const tier of pending.arcanumLevelsToChoose) {
      const row = document.createElement("label");
      row.className = "level-up-arcanum-row";
      row.textContent = `Niveau ${tier} : `;
      const select = document.createElement("select");
      select.dataset.arcanumTier = String(tier);
      for (const s of eligibleArcanumSpells(tier)) {
        const opt = document.createElement("option");
        opt.value = s.index;
        opt.textContent = s.name;
        select.appendChild(opt);
      }
      row.appendChild(select);
      sec.appendChild(row);
    }
    levelUpContent.appendChild(sec);
  }

  // Invocations occultes (Occultiste, phase 19) : N choix parmi le
  // catalogue, filtrés par prérequis de niveau et non déjà connues — même
  // pattern que "Nouveaux sorts" ci-dessus (case à cocher + compteur), mais
  // catalogue distinct (invocationCatalog, pas spellCatalog).
  if (pending.invocationChoiceRequired) {
    const known = new Set(me.invocations || []);
    const eligible = Object.values(invocationCatalog)
      .filter((inv) => !known.has(inv.index) && pending.toLevel >= (inv.prerequisiteLevel || 1))
      .sort((a, b) => a.name.localeCompare(b.name));
    const sec = document.createElement("section");
    sec.className = "level-up-section";
    sec.innerHTML = `<h4>Invocations occultes (<span id="lu-invocations-count">0</span> / ${pending.invocationsToChoose})</h4>`;
    const list = document.createElement("div");
    list.id = "lu-invocations-list";
    list.className = "level-up-checklist";
    for (const inv of eligible) {
      const label = document.createElement("label");
      label.innerHTML = `<input type="checkbox" value="${inv.index}"> ${inv.name}`;
      list.appendChild(label);
    }
    list.addEventListener("change", () => {
      const count = list.querySelectorAll('input[type="checkbox"]:checked').length;
      sec.querySelector("#lu-invocations-count").textContent = String(count);
    });
    sec.appendChild(list);
    levelUpContent.appendChild(sec);
  }

  // Échange d'un sort connu (optionnel, jamais requis).
  if (pending.spellSwapAvailable) {
    const known = (me.knownSpells || []).map((id) => spellCatalog[id]).filter((s) => s && s.level >= 1);
    const eligibleNew = eligibleSpellsForLevelUp(me);
    const sec = document.createElement("section");
    sec.className = "level-up-section";
    sec.innerHTML = `
      <label><input type="checkbox" id="lu-swap-toggle"> Échanger un sort connu</label>
      <div id="lu-swap-controls" hidden>
        <select id="lu-swap-old"></select>
        <span>→</span>
        <select id="lu-swap-new"></select>
      </div>
    `;
    levelUpContent.appendChild(sec);
    const oldSelect = sec.querySelector("#lu-swap-old");
    for (const s of known) {
      const opt = document.createElement("option");
      opt.value = s.index;
      opt.textContent = `${s.name} (niv. ${s.level})`;
      oldSelect.appendChild(opt);
    }
    const newSelect = sec.querySelector("#lu-swap-new");
    for (const s of eligibleNew) {
      const opt = document.createElement("option");
      opt.value = s.index;
      opt.textContent = `${s.name} (niv. ${s.level})`;
      newSelect.appendChild(opt);
    }
    sec.querySelector("#lu-swap-toggle").addEventListener("change", (e) => {
      sec.querySelector("#lu-swap-controls").hidden = !e.target.checked;
    });
  }

  // Amélioration de caractéristiques (ASI) ou talent.
  if (pending.asiChoiceRequired) {
    const sec = document.createElement("section");
    sec.className = "level-up-section";
    sec.innerHTML = `
      <h4>Amélioration</h4>
      <label><input type="radio" name="lu-asi-type" value="ability" checked> Caractéristiques (+2 à répartir)</label>
      <div id="lu-asi-ability-controls">
        <select id="lu-asi-mode">
          <option value="one">+2 sur une caractéristique</option>
          <option value="two">+1 sur deux caractéristiques</option>
        </select>
        <select id="lu-asi-ability-1"></select>
        <select id="lu-asi-ability-2"></select>
      </div>
      <label><input type="radio" name="lu-asi-type" value="feat"> Talent</label>
      <select id="lu-asi-feat-select" disabled></select>
      <div id="lu-magic-initiate-controls" hidden>
        <p>Initié à la magie — liste de sorts :</p>
        <select id="lu-mi-spelllist">
          <option value="cleric">Clerc</option>
          <option value="druid">Druide</option>
          <option value="wizard">Magicien</option>
        </select>
        <div>Cantrips : <select id="lu-mi-cantrip-1"></select> <select id="lu-mi-cantrip-2"></select></div>
        <div>Sort de niveau 1 : <select id="lu-mi-level-one"></select></div>
      </div>
    `;
    levelUpContent.appendChild(sec);

    const abilOptionsHtml = ["str", "dex", "con", "int", "wis", "cha"]
      .map((k) => `<option value="${k}">${DND5E_ABILITY_LABELS[k]} (${me.abilityScores?.[k] ?? 10})</option>`)
      .join("");
    sec.querySelector("#lu-asi-ability-1").innerHTML = abilOptionsHtml;
    sec.querySelector("#lu-asi-ability-2").innerHTML = abilOptionsHtml;
    sec.querySelector("#lu-asi-ability-2").selectedIndex = 1;

    sec.querySelector("#lu-asi-mode").addEventListener("change", (e) => {
      sec.querySelector("#lu-asi-ability-2").disabled = e.target.value === "one";
    });

    // Initié à la magie (Magic Initiate, phase 20) : reconstruit les
    // sélecteurs de cantrips/sort de niveau 1 pour la liste choisie —
    // appelé au chargement et à chaque changement de liste.
    function populateMagicInitiateSpellSelects() {
      const spellList = sec.querySelector("#lu-mi-spelllist").value;
      const cantrips = Object.values(spellCatalog)
        .filter((s) => s.level === 0 && s.classes?.some((c) => c.index === spellList))
        .sort((a, b) => a.name.localeCompare(b.name));
      const levelOne = Object.values(spellCatalog)
        .filter((s) => s.level === 1 && s.classes?.some((c) => c.index === spellList))
        .sort((a, b) => a.name.localeCompare(b.name));
      const cantripHtml = cantrips.map((s) => `<option value="${s.index}">${s.name}</option>`).join("");
      sec.querySelector("#lu-mi-cantrip-1").innerHTML = cantripHtml;
      sec.querySelector("#lu-mi-cantrip-2").innerHTML = cantripHtml;
      if (cantrips.length > 1) sec.querySelector("#lu-mi-cantrip-2").selectedIndex = 1;
      sec.querySelector("#lu-mi-level-one").innerHTML = levelOne
        .map((s) => `<option value="${s.index}">${s.name}</option>`)
        .join("");
    }
    sec.querySelector("#lu-mi-spelllist").addEventListener("change", populateMagicInitiateSpellSelects);
    populateMagicInitiateSpellSelects();

    featCatalogReady.then(() => {
      const featSelect = sec.querySelector("#lu-asi-feat-select");
      const known = new Set(me.feats || []);
      for (const feat of Object.values(featCatalog).filter((f) => !known.has(f.index))) {
        const opt = document.createElement("option");
        opt.value = feat.index;
        opt.textContent = feat.name;
        featSelect.appendChild(opt);
      }
      featSelect.addEventListener("change", () => {
        sec.querySelector("#lu-magic-initiate-controls").hidden = featSelect.value !== "magic-initiate";
      });
    });

    sec.querySelectorAll('input[name="lu-asi-type"]').forEach((r) => {
      r.addEventListener("change", () => {
        const isFeat = sec.querySelector('input[name="lu-asi-type"]:checked').value === "feat";
        sec.querySelector("#lu-asi-ability-controls").querySelectorAll("select").forEach((s) => (s.disabled = isFeat));
        sec.querySelector("#lu-asi-feat-select").disabled = !isFeat;
        const featSelect = sec.querySelector("#lu-asi-feat-select");
        sec.querySelector("#lu-magic-initiate-controls").hidden = !isFeat || featSelect.value !== "magic-initiate";
      });
    });
  }

  levelUpModal.hidden = false;
}

function collectLevelUpBody(pending) {
  const body = { player: PLAYER_ID };

  const hpChoice = levelUpContent.querySelector('input[name="lu-hp-choice"]:checked')?.value;
  body.hpChoice = hpChoice;
  if (hpChoice === "rolled") {
    if (luRolledHpValue == null) return { error: "Lance d'abord le dé de PV." };
    body.rolledHpValue = luRolledHpValue;
  }

  if (pending.subclassChoiceRequired) {
    body.chosenSubclass = document.getElementById("lu-subclass-select")?.value;
  }

  if (pending.spellChoiceRequired) {
    body.chosenSpells = [...levelUpContent.querySelectorAll('#lu-spells-list input[type="checkbox"]:checked')].map(
      (cb) => cb.value,
    );
  }

  if (pending.arcanumChoiceRequired) {
    const arcanumChoices = {};
    levelUpContent.querySelectorAll("select[data-arcanum-tier]").forEach((select) => {
      arcanumChoices[select.dataset.arcanumTier] = select.value;
    });
    body.arcanumChoices = arcanumChoices;
  }

  if (pending.invocationChoiceRequired) {
    body.chosenInvocations = [
      ...levelUpContent.querySelectorAll('#lu-invocations-list input[type="checkbox"]:checked'),
    ].map((cb) => cb.value);
  }

  const swapToggle = document.getElementById("lu-swap-toggle");
  if (pending.spellSwapAvailable && swapToggle?.checked) {
    body.replaceSpell = {
      oldSpellId: document.getElementById("lu-swap-old").value,
      newSpellId: document.getElementById("lu-swap-new").value,
    };
  }

  if (pending.asiChoiceRequired) {
    const type = levelUpContent.querySelector('input[name="lu-asi-type"]:checked')?.value;
    if (type === "feat") {
      const featId = document.getElementById("lu-asi-feat-select").value;
      body.asiChoice = { type: "feat", featId };
      if (featId === "magic-initiate") {
        body.asiChoice.magicInitiateChoice = {
          spellList: document.getElementById("lu-mi-spelllist").value,
          cantrips: [document.getElementById("lu-mi-cantrip-1").value, document.getElementById("lu-mi-cantrip-2").value],
          levelOneSpell: document.getElementById("lu-mi-level-one").value,
        };
      }
    } else {
      const mode = document.getElementById("lu-asi-mode").value;
      const a1 = document.getElementById("lu-asi-ability-1").value;
      const a2 = document.getElementById("lu-asi-ability-2").value;
      const abilityIncreases = mode === "one" ? { [a1]: 2 } : { [a1]: 1, [a2]: 1 };
      body.asiChoice = { type: "ability", abilityIncreases };
    }
  }

  return { body };
}

levelUpForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const pending = currentLevelUpPending;
  if (!pending) return;
  const { body, error } = collectLevelUpBody(pending);
  if (error) {
    levelUpError.textContent = error;
    return;
  }
  levelUpError.textContent = "";
  const submitBtn = levelUpForm.querySelector('button[type="submit"]');
  submitBtn.disabled = true;
  try {
    const res = await fetch("/level-up", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      levelUpError.textContent = data.error || "Montée de niveau refusée.";
    }
    // Succès : le modal se ferme via l'événement SSE level_up_resolved.
  } catch {
    levelUpError.textContent = "Impossible d'envoyer la montée de niveau.";
  } finally {
    submitBtn.disabled = false;
  }
});

// Rouvre/ferme le modal selon le pendingLevelUp reçu du serveur — récupère un
// choix laissé en attente après une reconnexion (rechargement de page), pas
// seulement au moment où l'événement level_up_available a été diffusé.
function syncLevelUpModal() {
  const pending = allPlayers[PLAYER_ID]?.pendingLevelUp;
  if (pending && levelUpModal.hidden) openLevelUpModal(pending);
  else if (!pending) levelUpModal.hidden = true;
}

// Onglets affichés par système — le système léger garde ses 5 onglets
// d'origine, dnd5e regroupe son catalogue SRD (armes/armures mondaines et
// magiques, objets magiques divers, équipement/outils courants) en 4 onglets.
const TABS_BY_SYSTEM = {
  leger: [
    { cat: "arme", label: "Armes", categories: ["arme"] },
    { cat: "armure", label: "Armures", categories: ["armure"] },
    { cat: "anneau", label: "Anneaux/Amulettes", categories: ["anneau"] },
    { cat: "potion-nourriture", label: "Potions/Nourriture", categories: ["potion", "nourriture"] },
    { cat: "parchemin", label: "Parchemins", categories: ["parchemin"] },
  ],
  dnd5e: [
    { cat: "weapon", label: "Armes", categories: ["weapon"] },
    { cat: "armor", label: "Armures", categories: ["armor"] },
    { cat: "magic", label: "Objets magiques", categories: ["magic"] },
    { cat: "gear", label: "Équipement", categories: ["gear"] },
  ],
};

let activeCat = TABS_BY_SYSTEM.leger[0].cat;

const inventoryPanel = document.getElementById("inventory-panel");
const inventoryOverlay = document.getElementById("inventory-overlay");
const inventoryContent = document.getElementById("inventory-content");
const inventoryTabsNav = document.getElementById("inventory-tabs");

// (Re)construit les onglets pour le système donné et recharge le catalogue
// d'objets correspondant — appelé au premier snapshot et à chaque changement
// de système (reset, reprise de campagne, chargement de sauvegarde).
function buildInventoryTabs(systemId) {
  const tabs = TABS_BY_SYSTEM[systemId] || TABS_BY_SYSTEM.leger;
  activeCat = tabs[0].cat;
  inventoryTabsNav.innerHTML = "";
  for (const tab of tabs) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "inventory-tab" + (tab.cat === activeCat ? " active" : "");
    btn.dataset.cat = tab.cat;
    btn.textContent = tab.label;
    btn.addEventListener("click", () => {
      activeCat = tab.cat;
      inventoryTabsNav.querySelectorAll(".inventory-tab").forEach((b) => b.classList.toggle("active", b === btn));
      renderInventoryTab(activeCat);
    });
    inventoryTabsNav.appendChild(btn);
  }
  itemCatalogReady = loadItemCatalog();
  if (inventoryPanel.classList.contains("open")) itemCatalogReady.then(() => renderInventoryTab(activeCat));
}
buildInventoryTabs(currentSystemId);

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

function renderInventoryTab(cat) {
  closeItemContextMenu();
  hideItemTooltip();
  inventoryContent.innerHTML = "";
  const me = allPlayers[PLAYER_ID];
  const tabs = TABS_BY_SYSTEM[currentSystemId] || TABS_BY_SYSTEM.leger;
  const categories = (tabs.find((t) => t.cat === cat) || {}).categories || [cat];
  const instances = (me?.inventory || []).filter((inst) => {
    const item = itemCatalog[inst.itemId];
    if (!item) {
      console.warn(`[inventaire] itemId inconnu du catalogue : "${inst.itemId}"`);
      return false;
    }
    return categories.includes(item.category);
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

const DND5E_MAGIC_KIND_LABELS = {
  potion: "Potion", scroll: "Parchemin", ring: "Anneau", wand: "Baguette",
  staff: "Bâton magique", rod: "Sceptre", ammunition: "Munition magique",
  "wondrous-items": "Objet merveilleux",
};

// Construit les lignes d'effet/mécanique propres à la catégorie d'un objet.
// Système léger : catégories arme/armure/anneau/potion/nourriture/parchemin.
// dnd5e : catégories weapon/armor/gear/magic (voir systems/dnd5e/index.js).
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
  } else if (item.category === "weapon" && item.weapon) {
    if (item.weapon.damageDice) lines.push(`Dégâts : ${item.weapon.damageDice} (${item.weapon.damageType || "?"})`);
    if (item.weapon.properties?.length) lines.push(`Propriétés : ${item.weapon.properties.join(", ")}`);
  } else if (item.category === "armor" && item.armor) {
    const ac = item.armor.armorClass;
    if (ac) lines.push(`Classe d'armure : ${ac.base}${ac.dexBonus ? " + DEX" : ""}`);
    if (item.armor.armorCategory) lines.push(`Type : ${item.armor.armorCategory}`);
    if (item.armor.stealthDisadvantage) lines.push("Désavantage en discrétion");
  } else if (item.category === "magic") {
    lines.push(`Type : ${DND5E_MAGIC_KIND_LABELS[item.magicKind] || item.magicKind}`);
    if (item.rarity) lines.push(`Rareté : ${item.rarity}`);
  }
  if (item.category === "armor" && item.armor?.strMinimum) {
    lines.push(`Prérequis : Force ≥ ${item.armor.strMinimum}`);
  }
  if (item.statRequirement) {
    const { stat, min } = item.statRequirement;
    lines.push(`Prérequis : ${STAT_LABELS[stat] || stat} ≥ ${min}`);
  }
  if (item.price) lines.push(`Prix : ${item.price}${typeof item.price === "number" ? " po" : ""}`);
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

  if (inst.quantity > 1) {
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

  if (["arme", "armure", "anneau", "weapon", "armor"].includes(item.category)) {
    if (inst.equipped) {
      actions.push({ label: "Enlever", run: () => postItemAction("/action-unequip", { player: PLAYER_ID, instanceId: inst.instanceId }) });
    } else if (item.category !== "anneau") {
      // Les anneaux (léger) n'ont pas d'effet mécanique codé — pas d'équipement.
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
  if (item.category === "magic") {
    // dnd5e : pas de mécanique dédiée par sous-type (potion/parchemin/baguette/
    // objet merveilleux...) — le MJ IA interprète l'effet narrativement.
    actions.push({ label: "Utiliser", run: () => postItemAction("/action-item-use", { player: PLAYER_ID, instanceId: inst.instanceId }) });
  }
  if (["arme", "armure", "anneau", "potion", "nourriture", "parchemin", "weapon", "armor", "gear", "magic"].includes(item.category)) {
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
      btn.textContent = playerLabel(p);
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

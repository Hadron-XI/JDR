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
  // Action Surge (docs/adr/classes/fighter.md chantier 2) : actionSurgeUsedThisTurn
  // vit dans combatState, pas dans allPlayers[me] — resynchronisé à chaque
  // combat_update (avancée de tour comprise), pas seulement à chaque hp_update.
  populateActionSurgeCheckbox();
  // Attaque à l'arme secondaire : la liste de cibles (monstres vivants) vit
  // aussi dans combatState — resynchronisée pour refléter un monstre vaincu
  // pendant le tour.
  populateOffhandAttackSelect();
  // Frappe bonus Arts martiaux / Rafale de coups : même besoin de
  // resynchronisation sur la liste de monstres vivants.
  populateMonkStrikeSelects();
  // Toucher purificateur : la liste d'effets actifs par cible vit aussi dans
  // combatState (activeEffects par participant).
  populateCleansingTouchSelect();
  // Sort jumelé : la 2e cible (monstre vivant) vit aussi dans combatState.
  populateMetamagicTwinTargetSelect();
  if (!combatState || !combatState.active) {
    combatStatusEl.hidden = true;
    combatStatusEl.innerHTML = "";
    updateActionFormState();
    renderActionBar();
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
    // durée restante en rounds, ex. "[Béni:8] [Entravé:2]". roundsRemaining
    // null (Rage persistante, Barbare niveau 15, docs/adr/classes/barbarian.md
    // point 4) : sans limite de durée, affiché "∞" plutôt que "null".
    const effectsLabel = (p.activeEffects || []).length
      ? ` ${p.activeEffects.map((e) => `[${e.label}:${e.roundsRemaining === null ? "∞" : e.roundsRemaining}]`).join(" ")}`
      : "";
    const li = document.createElement("li");
    li.className = "combat-participant" + (isCurrent ? " active" : "") + (p.hp <= 0 ? " down" : "");
    li.textContent = `${isCurrent ? "▶ " : ""}${p.name} — PV ${Math.max(0, p.hp)}/${p.hpMax}${statusLabel}${effectsLabel}${p.id === PLAYER_ID ? " (toi)" : ""}`;
    list.appendChild(li);
  }
  combatStatusEl.appendChild(list);

  // --- Auras du Paladin (Serment Sacré, docs/adr/classes/paladin.md) -------
  // Bandeau de GROUPE en lecture seule (les auras concernent tout le monde,
  // pas seulement le Paladin), pas un panneau de fiche personnelle — dérivé
  // ici côté client à partir de combatState/allPlayers déjà disponibles
  // (même doublon de logique d'affichage que DND5E_REACTIONS/DND5E_PREPARED_CLASSES) ;
  // l'effet mécanique réel reste entièrement calculé côté serveur
  // (gm.js#auraOfProtectionBonusFor/auraBlockingCondition), ce bandeau
  // n'influence jamais la résolution.
  const auras = activePaladinAuras();
  if (auras.length > 0) {
    const auraBar = document.createElement("p");
    auraBar.className = "combat-auras";
    auraBar.textContent = "🛡️ " + auras.map((a) => `${a.label} (${a.paladinName})`).join(" · ");
    combatStatusEl.appendChild(auraBar);
  }

  updateActionFormState();
  renderActionBar();
}

// Doublon d'affichage de gm.js#auraOfProtectionBonusFor/auraBlockingCondition
// (docs/adr/classes/paladin.md) — lecture seule, l'effet mécanique réel est
// entièrement calculé côté serveur quel que soit ce que ce bandeau affiche.
function activePaladinAuras() {
  if (!combatState?.active) return [];
  const auras = [];
  for (const participant of combatState.participants) {
    const pl = allPlayers[participant.id];
    if (pl?.classId !== "paladin") continue;
    const conscious = pl.alive && participant.hp > 0 && !pl.dying;
    if (!conscious) continue;
    if (pl.level >= 6) auras.push({ label: "Aura de protection", paladinName: pl.name });
    if (pl.level >= 10) auras.push({ label: "Aura de courage", paladinName: pl.name });
    if (pl.subclass === "devotion" && pl.level >= 7) auras.push({ label: "Aura de dévotion", paladinName: pl.name });
  }
  return auras;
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
  populateChannelDivinitySelect();
  populateHideBonusActionCheckbox();
  populateSecondWindCheckbox();
  populateActionSurgeCheckbox();
  populateOffhandAttackSelect();
  populateMonkStrikeSelects();
  populateMonkNoTargetBonusActions();
  populateRecklessAttackCheckbox();
  populateHurlThroughHellCheckbox();
  populateBardicInspirationSelect();
  populateCountercharmCheckbox();
  populateWildShapeSelect();
  populateCleansingTouchSelect();
  populatePrimevalAwarenessSelect();
  populateMetamagicSelect();
  populateFlexibleCastingSelects();
  renderActionBar();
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
    ${id === PLAYER_ID ? `<div class="wallet-badge" id="wallet-badge-${id}" hidden></div>` : ""}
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
  populateChannelDivinitySelect();
  populateHideBonusActionCheckbox();
  populateSecondWindCheckbox();
  populateActionSurgeCheckbox();
  populateOffhandAttackSelect();
  populateMonkStrikeSelects();
  populateMonkNoTargetBonusActions();
  populateRecklessAttackCheckbox();
  populateHurlThroughHellCheckbox();
  populateBardicInspirationSelect();
  populateCountercharmCheckbox();
  populateWildShapeSelect();
  populateCleansingTouchSelect();
  populatePrimevalAwarenessSelect();
  populateMetamagicSelect();
  populateFlexibleCastingSelects();
  updateActionFormState();
  renderActionBar();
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
      // Bascule de mise en page (docs/adr/UI/02-phase-2-structure-barre-action.md)
      // — posée à chaque snapshot (pas seulement au changement) pour couvrir
      // le tout premier rendu, où currentSystemId démarre à "leger" par défaut.
      document.body.classList.toggle("system-dnd5e", currentSystemId === "dnd5e");
      document.body.classList.toggle("system-leger", currentSystemId !== "dnd5e");
      document.getElementById("sheet-toggle").hidden = currentSystemId !== "dnd5e";
      document.getElementById("rest-short").hidden = currentSystemId !== "dnd5e";
      document.getElementById("rest-long").hidden = currentSystemId !== "dnd5e";
      document.getElementById("dev-toggle").hidden = !event.devMode;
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
        itemCatalogReady.then(updateWalletBadge);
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

    case "combat_loot":
      appendSystem(event.text);
      break;

    case "inventory_update":
      if (allPlayers[PLAYER_ID]) allPlayers[PLAYER_ID].inventory = event.inventory;
      if (inventoryPanel.classList.contains("open")) renderInventoryTab(activeCat);
      itemCatalogReady.then(updateWalletBadge);
      break;

    case "shop_open":
      itemCatalogReady.then(() =>
        openShopPanel({ merchantId: event.merchantId, name: event.name, stock: event.stock }),
      );
      break;

    case "shop_update":
      updateShopStock(event.merchantId, event.stock);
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
      document.getElementById("dev-toggle").hidden = true;
      closeDevPanel();
      devContent.innerHTML = "";
      shortRestsRemaining = 2;
      currentSystemId = "leger";
      document.body.classList.remove("system-dnd5e");
      document.body.classList.add("system-leger");
      renderActionBar();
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

    case "dev_log":
      appendDevLog(event);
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

  // Payload assemblé depuis ACTION_DEFINITIONS (voir plus bas) — remplace
  // l'ancienne lecture directe des ~25 éléments DOM du formulaire, même forme
  // de payload finale envoyée à POST /action.
  const actionPayload = buildActionPayload();

  input.value = "";
  submitBtn.disabled = true;

  try {
    const res = await fetch("/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ player: PLAYER_ID, text, ...actionPayload }),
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
      channelDivinitySelect.value = "";
      preserveLifeTargetSelect.value = "";
      preserveLifeAmountInput.value = "";
      preserveLifeTargetSelect.hidden = true;
      preserveLifeAmountInput.hidden = true;
      hideBonusActionCheck.checked = false;
      wildShapeSelect.value = "";
      wildShapeRevertCheck.checked = false;
      recklessAttackCheck.checked = false;
      hurlThroughHellCheck.checked = false;
      bardicInspirationSelect.value = "";
      countercharmCheck.checked = false;
      secondWindCheck.checked = false;
      actionSurgeCheck.checked = false;
      offhandAttackSelect.value = "";
      martialArtsStrikeSelect.value = "";
      flurryOfBlowsSelect.value = "";
      patientDefenseCheck.checked = false;
      stepOfTheWindCheck.checked = false;
      cleansingTouchTargetSelect.value = "";
      populateCleansingTouchEffectSelect();
      primevalAwarenessSelect.value = "";
      metamagicSelect.value = "";
      metamagicTwinTargetSelect.value = "";
      createSpellSlotSelect.value = "";
      convertSpellSlotSelect.value = "";
      populateWildShapeSelect();
      populateBardicInspirationSelect();
      populateSecondWindCheckbox();
      populateActionSurgeCheckbox();
      populateOffhandAttackSelect();
      populateMonkStrikeSelects();
      populateMonkNoTargetBonusActions();
      populateCleansingTouchSelect();
      populatePrimevalAwarenessSelect();
      populateMetamagicSelect();
      populateFlexibleCastingSelects();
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

// --- Panneau historique ----------------------------------------------------

const historyPanel   = document.getElementById("history-panel");
const historyOverlay = document.getElementById("history-overlay");
const historyContent = document.getElementById("history-content");

function openHistoryPanel() {
  closeSheetPanel(); // même côté (droite) — un seul panneau ouvert à la fois
  closeShopPanel();
  closeDevPanel();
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
  closeShopPanel();
  closeDevPanel();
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

// --- Panneau boutique (dnd5e, chantier marchand) ----------------------------
// Ouvert automatiquement pour TOUS les joueurs à la réception de l'événement
// SSE "shop_open" (diffusé par server.js quand le MJ pose la balise
// [BOUTIQUE:id_marchand]) — chacun achète avec sa propre bourse. Le stock
// vient du serveur (gameState.merchants, prix/quantités authoritatifs) ; le
// panneau ne fait qu'afficher et poster l'achat, jamais de calcul de prix
// côté client au-delà de l'estimation d'activation du bouton (le serveur
// revalide tout dans POST /action-shop-buy).

const shopPanel = document.getElementById("shop-panel");
const shopOverlay = document.getElementById("shop-overlay");
const shopContent = document.getElementById("shop-content");
const shopTitle = document.getElementById("shop-title");
const shopToggleBtn = document.getElementById("shop-toggle");

let lastShopData = null; // { merchantId, name, stock } — dernière boutique rencontrée, pour #shop-toggle

function openShopPanel(data) {
  closeHistoryPanel(); // même côté (droite) — un seul panneau ouvert à la fois
  closeSheetPanel();
  closeDevPanel();
  lastShopData = data;
  shopToggleBtn.hidden = false;
  shopTitle.textContent = `🛒 ${data.name}`;
  shopPanel.classList.add("open");
  shopOverlay.classList.add("visible");
  renderShopPanel();
}

function closeShopPanel() {
  shopPanel.classList.remove("open");
  shopOverlay.classList.remove("visible");
}

// Rafraîchit le stock affiché après un achat (le sien ou celui d'un autre
// joueur, diffusé à tout le monde) sans changer de marchand ni rouvrir le panneau.
function updateShopStock(merchantId, stock) {
  if (!lastShopData || lastShopData.merchantId !== merchantId) return;
  lastShopData.stock = stock;
  if (shopPanel.classList.contains("open")) renderShopPanel();
}

function renderShopPanel() {
  shopContent.innerHTML = "";
  if (!lastShopData || lastShopData.stock.length === 0) {
    shopContent.innerHTML = '<p class="synopsis-placeholder">Rien en vente pour l\'instant.</p>';
    return;
  }
  const myWalletCp = walletValueCp(allPlayers[PLAYER_ID]);
  for (const entry of lastShopData.stock) {
    const item = itemCatalog[entry.itemId];
    if (!item) continue;
    const priceCp = costToCp(entry.price);
    const outOfStock = entry.quantity != null && entry.quantity <= 0;

    const row = document.createElement("div");
    row.className = "shop-item";

    const emoji = document.createElement("span");
    emoji.className = "shop-item-emoji";
    emoji.textContent = item.emoji || "❔";
    row.appendChild(emoji);

    const name = document.createElement("span");
    name.className = "shop-item-name";
    name.textContent = item.name;
    row.appendChild(name);

    const price = document.createElement("span");
    price.className = "shop-item-price";
    price.textContent = formatCp(priceCp) || "—";
    row.appendChild(price);

    const qty = document.createElement("span");
    qty.className = "shop-item-qty";
    qty.textContent = entry.quantity == null ? "" : outOfStock ? "épuisé" : `${entry.quantity} restant(s)`;
    row.appendChild(qty);

    const buyBtn = document.createElement("button");
    buyBtn.type = "button";
    buyBtn.textContent = "Acheter";
    buyBtn.disabled = outOfStock || myWalletCp < priceCp;
    buyBtn.addEventListener("click", () => buyFromShop(lastShopData.merchantId, entry.itemId));
    row.appendChild(buyBtn);

    shopContent.appendChild(row);
  }
}

async function buyFromShop(merchantId, itemId) {
  try {
    const res = await fetch("/action-shop-buy", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ player: PLAYER_ID, merchantId, itemId, quantity: 1 }),
    });
    const data = await res.json();
    if (!res.ok) {
      appendSystem(`⚠️ ${data.error || "Achat impossible."}`);
      return;
    }
    if (allPlayers[PLAYER_ID]) allPlayers[PLAYER_ID].inventory = data.inventory;
    updateShopStock(merchantId, data.stock);
    updateWalletBadge();
    if (inventoryPanel.classList.contains("open")) renderInventoryTab(activeCat);
  } catch {
    appendSystem("⚠️ Impossible de contacter le serveur.");
  }
}

shopToggleBtn.addEventListener("click", () => {
  if (lastShopData) openShopPanel(lastShopData);
});
document.getElementById("shop-close").addEventListener("click", closeShopPanel);
shopOverlay.addEventListener("click", closeShopPanel);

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

// Classes qui préparent leurs sorts (POST /prepare-spells) plutôt que d'en
// connaître un sous-ensemble figé — doublon client de
// server.js#PREPARED_SPELLS_CLASSES, voir docs/adr/classes/wizard.md
// chantier 1.
const DND5E_PREPARED_CLASSES = new Set(["cleric", "druid", "paladin", "wizard"]);

// Réactions à cases à cocher, doublon client de
// systems/dnd5e/reactions.js#REACTION_DEFINITIONS — voir docs/adr/classes/rogue.md
// chantier "Réactions". Le prérequis fait foi côté serveur (POST /reactions) ;
// ce doublon ne sert qu'à décider quelles cases afficher.
const DND5E_REACTIONS = [
  { id: "uncanny-dodge", label: "Esquive expéditive", eligible: (me) => me.classId === "rogue" && me.level >= 5 },
  {
    id: "indomitable",
    label: "Indomptable",
    eligible: (me) => me.classId === "fighter" && (me.resources?.indomitable?.current ?? 0) > 0,
  },
  {
    id: "protection",
    label: "Protection",
    eligible: (me) => me.classId === "fighter" && (me.feats || []).includes("protection"),
  },
  {
    id: "deflect-missiles",
    label: "Déviation de projectiles",
    eligible: (me) => me.classId === "monk" && me.level >= 3,
  },
  {
    id: "stroke-of-luck",
    label: "Coup de chance",
    eligible: (me) => me.classId === "rogue" && me.level >= 20,
  },
  {
    id: "dark-ones-own-luck",
    label: "Chance du Sombre Mécène",
    eligible: (me) => me.classId === "warlock" && me.subclass === "fiend" && me.level >= 6,
  },
];

// Nombre de sorts préparés, doublon d'affichage de
// dnd5eRules.preparedSpellsCount (systems/dnd5e/rules-engine.js) — même
// registre que dnd5eProficiencyBonus ci-dessus.
const PREPARED_SPELLS_ABILITY_BY_CLASS = { cleric: "wis", druid: "wis", paladin: "cha", wizard: "int" };
function preparedSpellsCountClient(classId, level, abilityScores) {
  const abilityKey = PREPARED_SPELLS_ABILITY_BY_CLASS[classId];
  if (!abilityKey) return 0;
  const mod = abilityModifier(abilityScores[abilityKey]);
  const base = classId === "paladin" ? mod + Math.floor(level / 2) : mod + level;
  return Math.max(1, base);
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

// Ennemi juré (Rôdeur, docs/adr/classes/ranger.md) — doublon client des 14
// types de systems/dnd5e/favored-enemy.js#FAVORED_ENEMY_TYPES, même principe
// que character-creator.js#FAVORED_ENEMY_LABELS.
const FAVORED_ENEMY_LABELS = {
  aberration: "Aberration", beast: "Bête", celestial: "Céleste", construct: "Artificiel",
  dragon: "Dragon", elemental: "Élémentaire", fey: "Fée", fiend: "Fiélon", giant: "Géant",
  humanoid: "Humanoïde", monstrosity: "Monstruosité", ooze: "Vase", plant: "Plante", undead: "Mort-vivant",
};

// Métamagie (Ensorceleur, docs/adr/classes/sorcerer.md chantier 2) — doublon
// client de systems/dnd5e/metamagic.js#METAMAGIC_OPTIONS (libellés seulement,
// le serveur reste seul juge de la connaissance/du coût réel).
const METAMAGIC_LABELS = {
  "careful-spell": "Sort prudent", "distant-spell": "Sort distant", "empowered-spell": "Sort amplifié",
  "extended-spell": "Sort prolongé", "heightened-spell": "Sort intensifié", "quickened-spell": "Sort accéléré",
  "subtle-spell": "Sort discret", "twinned-spell": "Sort jumelé",
};

// Types de dégâts SRD, doublon client de systems/dnd5e/data/damage-types.json
// (libellés seulement) — sert uniquement au sélecteur de Résilience infernale
// (Occultiste Fiélon, docs/adr/classes/warlock.md 2c) ; le serveur reste seul
// juge de la validité (POST /fiendish-resilience).
const DND5E_DAMAGE_TYPE_LABELS = {
  acid: "Acide", bludgeoning: "Contondant", cold: "Froid", fire: "Feu", force: "Force",
  lightning: "Foudre", necrotic: "Nécrotique", piercing: "Perforant", poison: "Poison",
  psychic: "Psychique", radiant: "Radiant", slashing: "Tranchant", thunder: "Tonnerre",
};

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
  // PV temporaires (Occultiste Fiélon, docs/adr/classes/warlock.md 2a) —
  // pool distinct des PV réels, affiché en plus sans jamais s'y additionner.
  const tempHpLabel = me.tempHp > 0 ? ` (+${me.tempHp} temp.)` : "";
  hpBlock.innerHTML = `<h4>Points de vie</h4><p>${Math.max(0, me.hp)} / ${me.maxHp}${tempHpLabel}</p>`;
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
    // Expertise (Voleur/Barde, docs/adr/classes/rogue.md) : double le bonus
    // de maîtrise plutôt que de l'ajouter deux fois — même règle que
    // rules-engine.js#resolveSkillCheck.
    const expert = proficient && (me.expertiseSkills || []).includes(skill.id);
    const modifier = abilityModifier(score) + (expert ? 2 : proficient ? 1 : 0) * dnd5eProficiencyBonus(me.level);
    const marker = expert ? "◆ " : proficient ? "● " : "";
    const li = document.createElement("li");
    li.innerHTML = `<span>${marker}${skill.name} <i>(${DND5E_ABILITY_LABELS[skill.ability]})</i></span><b>${fmtModifier(modifier)}</b>`;
    skillList.appendChild(li);
  }
  skillBlock.appendChild(skillList);
  sheetContent.appendChild(skillBlock);

  // Ennemis jurés (Rôdeur, docs/adr/classes/ranger.md) — lecture seule,
  // même registre d'affichage que les capacités de sous-classe ci-dessous.
  if ((me.favoredEnemies || []).length > 0) {
    const favoredEnemyBlock = document.createElement("div");
    favoredEnemyBlock.className = "sheet-block";
    const labels = me.favoredEnemies.map((id) => FAVORED_ENEMY_LABELS[id] || id).join(", ");
    favoredEnemyBlock.innerHTML = `<h4>Ennemis jurés</h4><p>${labels}</p>`;
    sheetContent.appendChild(favoredEnemyBlock);
  }

  // --- Capacités de sous-classe débloquées (phase 26) — texte SRD en
  // lecture seule, calculé côté serveur (subclassFeaturesUpToLevel) et
  // envoyé dans chaque snapshot joueur ; aucune mécanique n'y est câblée.
  if ((me.subclassFeatures || []).length > 0) {
    const subclassBlock = document.createElement("div");
    subclassBlock.className = "sheet-block";
    subclassBlock.innerHTML = "<h4>Capacités de sous-classe</h4>";
    const list = document.createElement("ul");
    list.className = "sheet-subclass-features";
    for (const f of me.subclassFeatures) {
      const li = document.createElement("li");
      li.innerHTML = `<b>${f.name}</b><p>${f.desc.join(" ")}</p>`;
      list.appendChild(li);
    }
    subclassBlock.appendChild(list);
    sheetContent.appendChild(subclassBlock);
  }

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

  // --- Réactions (Voleur — Esquive expéditive, docs/adr/classes/rogue.md
  // chantier "Réactions") — panneau à cases à cocher : le joueur active/
  // désactive à l'avance, le serveur applique automatiquement le déclencheur
  // quand il survient (voir gm.js#resolveMonsterTurn). Le catalogue de
  // définitions n'a pas besoin d'être exposé côté client au-delà de ce qui
  // est déjà dans `me` — même logique que les autres blocs conditionnels de
  // la fiche (Conduit Divin, Se cacher...).
  const eligibleReactions = DND5E_REACTIONS.filter((r) => r.eligible(me));
  if (eligibleReactions.length > 0) {
    const reactBlock = document.createElement("div");
    reactBlock.className = "sheet-block";
    reactBlock.innerHTML = "<h4>Réactions</h4>";
    const list = document.createElement("ul");
    list.className = "sheet-skills";
    for (const r of eligibleReactions) {
      const li = document.createElement("li");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = (me.reactionsEnabled || []).includes(r.id);
      checkbox.addEventListener("change", async () => {
        const desired = checkbox.checked;
        checkbox.disabled = true;
        try {
          const res = await fetch("/reactions", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ player: PLAYER_ID, reactionId: r.id, enabled: desired }),
          });
          if (!res.ok) {
            const data = await res.json().catch(() => ({}));
            appendSystem(`⚠️ ${data.error || "Réaction refusée."}`);
            checkbox.checked = !desired;
          }
        } catch {
          appendSystem("⚠️ Impossible de mettre à jour la réaction.");
          checkbox.checked = !desired;
        } finally {
          checkbox.disabled = false;
        }
      });
      const label = document.createElement("label");
      label.textContent = r.label;
      li.appendChild(checkbox);
      li.appendChild(label);
      list.appendChild(li);
    }
    reactBlock.appendChild(list);
    sheetContent.appendChild(reactBlock);
  }

  // --- Résilience infernale (Fiendish Resilience, Occultiste Fiélon niv. 10+,
  // docs/adr/classes/warlock.md 2c) — choix d'un type de dégâts hors combat
  // (POST /fiendish-resilience), même schéma que le bloc "Préparation des
  // sorts" ci-dessous (select + bouton de validation), mais un seul champ
  // donc pas de compteur de sélection à afficher.
  if (me.classId === "warlock" && me.subclass === "fiend" && me.level >= 10) {
    const resilBlock = document.createElement("div");
    resilBlock.className = "sheet-block";
    resilBlock.innerHTML = "<h4>Résilience infernale</h4>";
    const currentLabel = document.createElement("p");
    currentLabel.className = "sheet-sub";
    currentLabel.textContent = me.fiendishResilienceType
      ? `Type actuel : ${DND5E_DAMAGE_TYPE_LABELS[me.fiendishResilienceType] || me.fiendishResilienceType}`
      : "Aucun type choisi.";
    resilBlock.appendChild(currentLabel);

    const select = document.createElement("select");
    const emptyOpt = document.createElement("option");
    emptyOpt.value = "";
    emptyOpt.textContent = "— Choisir un type —";
    select.appendChild(emptyOpt);
    for (const [id, label] of Object.entries(DND5E_DAMAGE_TYPE_LABELS)) {
      const opt = document.createElement("option");
      opt.value = id;
      opt.textContent = label;
      if (id === me.fiendishResilienceType) opt.selected = true;
      select.appendChild(opt);
    }
    resilBlock.appendChild(select);

    const submitBtn = document.createElement("button");
    submitBtn.type = "button";
    submitBtn.className = "sheet-levelup-btn";
    submitBtn.textContent = "Choisir";
    submitBtn.addEventListener("click", async () => {
      if (!select.value) return;
      submitBtn.disabled = true;
      try {
        const res = await fetch("/fiendish-resilience", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ player: PLAYER_ID, damageType: select.value }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          appendSystem(`⚠️ ${data.error || "Choix refusé."}`);
        } else {
          currentLabel.textContent = `Type actuel : ${DND5E_DAMAGE_TYPE_LABELS[select.value] || select.value}`;
        }
      } catch {
        appendSystem("⚠️ Impossible d'envoyer le choix de résilience infernale.");
      } finally {
        submitBtn.disabled = false;
      }
    });
    resilBlock.appendChild(submitBtn);
    sheetContent.appendChild(resilBlock);
  }

  // --- Spell Mastery (Magicien niveau 18+, docs/adr/classes/wizard.md
  // chantier 3) — choix (ou échange) d'un sort de niveau 1 et d'un sort de
  // niveau 2 du grimoire, castables à volonté à leur niveau de base tant
  // qu'ils restent préparés (le compteur "préparé" est affiché dans le bloc
  // "Préparation des sorts" ci-dessous, pas dupliqué ici). Même schéma que
  // Résilience infernale ci-dessus : 2 select + bouton de validation.
  if (me.classId === "wizard" && me.level >= 18) {
    const grimoire = (me.knownSpells || []).map((id) => spellCatalog[id]).filter(Boolean);
    const level1Spells = grimoire.filter((s) => s.level === 1);
    const level2Spells = grimoire.filter((s) => s.level === 2);

    const masteryBlock = document.createElement("div");
    masteryBlock.className = "sheet-block";
    masteryBlock.innerHTML = "<h4>Spell Mastery</h4>";
    const currentLabel = document.createElement("p");
    currentLabel.className = "sheet-sub";
    currentLabel.textContent = me.spellMastery
      ? `Actuel : ${spellCatalog[me.spellMastery.level1]?.name || me.spellMastery.level1} / ${spellCatalog[me.spellMastery.level2]?.name || me.spellMastery.level2}`
      : "Aucun sort choisi.";
    masteryBlock.appendChild(currentLabel);

    function buildSpellSelect(spells, currentId) {
      const select = document.createElement("select");
      const emptyOpt = document.createElement("option");
      emptyOpt.value = "";
      emptyOpt.textContent = "— Choisir un sort —";
      select.appendChild(emptyOpt);
      for (const s of spells) {
        const opt = document.createElement("option");
        opt.value = s.index;
        opt.textContent = `${s.name} (niv. ${s.level})`;
        if (s.index === currentId) opt.selected = true;
        select.appendChild(opt);
      }
      return select;
    }

    const level1Select = buildSpellSelect(level1Spells, me.spellMastery?.level1);
    const level2Select = buildSpellSelect(level2Spells, me.spellMastery?.level2);
    masteryBlock.appendChild(level1Select);
    masteryBlock.appendChild(level2Select);

    const masterySubmitBtn = document.createElement("button");
    masterySubmitBtn.type = "button";
    masterySubmitBtn.className = "sheet-levelup-btn";
    masterySubmitBtn.textContent = "Choisir";
    masterySubmitBtn.addEventListener("click", async () => {
      if (!level1Select.value || !level2Select.value) return;
      masterySubmitBtn.disabled = true;
      try {
        const res = await fetch("/spell-mastery", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ player: PLAYER_ID, level1: level1Select.value, level2: level2Select.value }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          appendSystem(`⚠️ ${data.error || "Choix refusé."}`);
        } else {
          currentLabel.textContent = `Actuel : ${spellCatalog[level1Select.value]?.name} / ${spellCatalog[level2Select.value]?.name}`;
        }
      } catch {
        appendSystem("⚠️ Impossible d'envoyer le choix de Spell Mastery.");
      } finally {
        masterySubmitBtn.disabled = false;
      }
    });
    masteryBlock.appendChild(masterySubmitBtn);
    sheetContent.appendChild(masteryBlock);
  }

  // --- Sorts signature (Signature Spell, Magicien niveau 20+, docs/adr/
  // classes/wizard.md chantier 4) — choix (ou échange) de deux sorts de
  // niveau 3 du grimoire, toujours considérés comme préparés, castables via
  // le pool de charges signatureSpellUses (affiché dans le bloc "Ressources"
  // ci-dessus comme toute autre ressource à charges).
  if (me.classId === "wizard" && me.level >= 20) {
    const grimoire = (me.knownSpells || []).map((id) => spellCatalog[id]).filter(Boolean);
    const level3Spells = grimoire.filter((s) => s.level === 3);

    const sigBlock = document.createElement("div");
    sigBlock.className = "sheet-block";
    sigBlock.innerHTML = "<h4>Sorts signature</h4>";
    const currentLabel = document.createElement("p");
    currentLabel.className = "sheet-sub";
    currentLabel.textContent =
      (me.signatureSpells || []).length === 2
        ? `Actuel : ${me.signatureSpells.map((id) => spellCatalog[id]?.name || id).join(" / ")}`
        : "Aucun sort choisi.";
    sigBlock.appendChild(currentLabel);

    function buildLevel3Select(currentId) {
      const select = document.createElement("select");
      const emptyOpt = document.createElement("option");
      emptyOpt.value = "";
      emptyOpt.textContent = "— Choisir un sort —";
      select.appendChild(emptyOpt);
      for (const s of level3Spells) {
        const opt = document.createElement("option");
        opt.value = s.index;
        opt.textContent = s.name;
        if (s.index === currentId) opt.selected = true;
        select.appendChild(opt);
      }
      return select;
    }

    const spellASelect = buildLevel3Select(me.signatureSpells?.[0]);
    const spellBSelect = buildLevel3Select(me.signatureSpells?.[1]);
    sigBlock.appendChild(spellASelect);
    sigBlock.appendChild(spellBSelect);

    const sigSubmitBtn = document.createElement("button");
    sigSubmitBtn.type = "button";
    sigSubmitBtn.className = "sheet-levelup-btn";
    sigSubmitBtn.textContent = "Choisir";
    sigSubmitBtn.addEventListener("click", async () => {
      if (!spellASelect.value || !spellBSelect.value || spellASelect.value === spellBSelect.value) return;
      sigSubmitBtn.disabled = true;
      try {
        const res = await fetch("/signature-spells", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ player: PLAYER_ID, spellIds: [spellASelect.value, spellBSelect.value] }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          appendSystem(`⚠️ ${data.error || "Choix refusé."}`);
        } else {
          currentLabel.textContent = `Actuel : ${spellCatalog[spellASelect.value]?.name} / ${spellCatalog[spellBSelect.value]?.name}`;
        }
      } catch {
        appendSystem("⚠️ Impossible d'envoyer le choix de sorts signature.");
      } finally {
        sigSubmitBtn.disabled = false;
      }
    });
    sigBlock.appendChild(sigSubmitBtn);
    sheetContent.appendChild(sigBlock);
  }

  // --- Forme sauvage active (Druide, docs/adr/classes/druid.md) — affichage
  // informationnel seul ; l'activation/la reprise de forme humaine se font
  // depuis la barre d'action (wild-shape-select/wild-shape-revert-check),
  // pas ici, pour rester le seul chemin qui passe par POST /action (l'action
  // du tour est consommée à l'activation, RAW).
  if (me.wildShapeForm) {
    const wsBlock = document.createElement("div");
    wsBlock.className = "sheet-block";
    wsBlock.innerHTML = `<h4>Forme sauvage</h4><p class="sheet-sub">Forme actuelle : ${me.wildShapeForm.name || me.wildShapeForm.monsterId}</p>`;
    sheetContent.appendChild(wsBlock);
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

  // --- Préparation des sorts (Clerc/Druide/Paladin/Magicien, docs/adr/classes/
  // wizard.md chantier 1) — sélection parmi le grimoire (Magicien) ou toute
  // la liste de classe accessible au niveau (Clerc/Druide/Paladin), distincte
  // du bloc "Sorts" ci-dessus qui n'affiche que ce qui est déjà préparé.
  if (DND5E_PREPARED_CLASSES.has(me.classId)) {
    const prepBlock = document.createElement("div");
    prepBlock.className = "sheet-block";
    const maxTier = spellSlotEntries.reduce((max, [key]) => Math.max(max, parseInt(key.slice(9), 10)), 0);
    const maxPrepared = preparedSpellsCountClient(me.classId, me.level, me.abilityScores);
    const eligible =
      me.classId === "wizard"
        ? (me.knownSpells || []).map((id) => spellCatalog[id]).filter(Boolean)
        : Object.values(spellCatalog).filter(
            (s) => s.level <= maxTier && s.classes?.some((c) => c.index === me.classId),
          );
    eligible.sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));
    const prepared = new Set(me.preparedSpells || []);

    const countLabel = document.createElement("p");
    countLabel.className = "sheet-sub";
    countLabel.textContent = `${prepared.size} / ${maxPrepared} préparés`;
    prepBlock.innerHTML = "<h4>Préparation des sorts</h4>";
    prepBlock.appendChild(countLabel);

    const list = document.createElement("ul");
    list.className = "sheet-skills";
    eligible.forEach((spell) => {
      const li = document.createElement("li");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.value = spell.index;
      checkbox.checked = prepared.has(spell.index);
      checkbox.addEventListener("change", () => {
        const count = list.querySelectorAll("input:checked").length;
        countLabel.textContent = `${count} / ${maxPrepared} préparés`;
      });
      const label = document.createElement("label");
      label.textContent = spell.level === 0 ? `${spell.name} (mineur)` : `${spell.name} (niv. ${spell.level})`;
      li.appendChild(checkbox);
      li.appendChild(label);
      list.appendChild(li);
    });
    prepBlock.appendChild(list);

    const submitBtn = document.createElement("button");
    submitBtn.type = "button";
    submitBtn.className = "sheet-levelup-btn";
    submitBtn.textContent = "Valider la préparation";
    submitBtn.addEventListener("click", async () => {
      const spellIds = [...list.querySelectorAll("input:checked")].map((cb) => cb.value);
      submitBtn.disabled = true;
      try {
        const res = await fetch("/prepare-spells", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ player: PLAYER_ID, spellIds }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          appendSystem(`⚠️ ${data.error || "Préparation refusée."}`);
        }
      } catch {
        appendSystem("⚠️ Impossible d'envoyer la préparation de sorts.");
      } finally {
        submitBtn.disabled = false;
      }
    });
    prepBlock.appendChild(submitBtn);

    sheetContent.appendChild(prepBlock);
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

// --- Panneau développeur (mode développeur, voir /admin) --------------------
// Reçoit un événement SSE "dev_log" à chaque tour MJ (voir server.js#broadcastDevLog)
// : contexte envoyé/reçu (message joueur, bloc système volatile, réponse
// brute) + détail structuré des calculs de combat (traceCombat, gm.js). Le
// bloc système STABLE (potentiellement volumineux en dnd5e) n'est jamais
// poussé en SSE — il est tiré à l'ouverture du panneau via /dev/system-prompt.

const devPanel = document.getElementById("dev-panel");
const devOverlay = document.getElementById("dev-overlay");
const devContent = document.getElementById("dev-content");
const devSystemPromptContent = document.getElementById("dev-system-prompt-content");

function openDevPanel() {
  closeHistoryPanel(); // même côté (droite) — un seul panneau ouvert à la fois
  closeSheetPanel();
  closeShopPanel();
  devPanel.classList.add("open");
  devOverlay.classList.add("visible");
  loadDevSystemPrompt();
}

function closeDevPanel() {
  devPanel.classList.remove("open");
  devOverlay.classList.remove("visible");
}

document.getElementById("dev-toggle").addEventListener("click", openDevPanel);
document.getElementById("dev-close").addEventListener("click", closeDevPanel);
devOverlay.addEventListener("click", closeDevPanel);

async function loadDevSystemPrompt() {
  try {
    const blocks = await fetch("/dev/system-prompt").then((r) => r.json());
    devSystemPromptContent.textContent = blocks.map((b) => b.text).join("\n\n---\n\n");
  } catch {
    devSystemPromptContent.textContent = "Impossible de charger le system prompt.";
  }
}

const DEV_KIND_LABELS = { player_turn: "Tour joueur", opening: "Narration d'ouverture", monster_turn: "Tour monstre" };

function appendDevLog(event) {
  const entry = document.createElement("div");
  entry.className = "dev-entry";

  const header = document.createElement("div");
  header.className = "dev-entry-header";
  header.textContent = `${event.label || DEV_KIND_LABELS[event.kind] || event.kind} — ${new Date(event.timestamp).toLocaleTimeString()}`;
  entry.appendChild(header);

  const contextDetails = document.createElement("details");
  const contextSummary = document.createElement("summary");
  contextSummary.textContent = "Contexte MJ";
  contextDetails.appendChild(contextSummary);
  const contextBlock = document.createElement("pre");
  contextBlock.className = "dev-block";
  contextBlock.textContent =
    `[Message envoyé]\n${event.userMessage || ""}\n\n` +
    (event.volatileSystemBlock ? `[Bloc système volatile]\n${event.volatileSystemBlock}\n\n` : "") +
    `[Réponse brute du MJ]\n${event.responseText || ""}`;
  contextDetails.appendChild(contextBlock);
  entry.appendChild(contextDetails);

  const combatDetails = document.createElement("details");
  const combatSummary = document.createElement("summary");
  combatSummary.textContent = `Combat (${event.combat?.length || 0})`;
  combatDetails.appendChild(combatSummary);
  const combatBlock = document.createElement("pre");
  combatBlock.className = "dev-block";
  combatBlock.textContent =
    event.combat && event.combat.length > 0
      ? event.combat.map((step) => JSON.stringify(step, null, 2)).join("\n\n")
      : "Pas de calcul de combat pour ce tour (exploration ou système léger).";
  combatDetails.appendChild(combatBlock);
  entry.appendChild(combatDetails);

  devContent.appendChild(entry);
  devContent.scrollTop = devContent.scrollHeight;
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

// --- Bourse (dnd5e) ----------------------------------------------------
// La monnaie vit dans l'inventaire comme des piles d'objets empilables
// (copper-piece/silver-piece/gold-piece, systems/dnd5e/currency.js) — pas de
// compteur séparé côté serveur. Affichée uniquement sur la carte du joueur
// lui-même : le snapshot des AUTRES joueurs ne contient jamais leur
// inventaire (sanitizePlayersForBroadcast, server.js), donc leur bourse
// n'est pas connue du client.
function walletValueCp(player) {
  return (player?.inventory || []).reduce((sum, inst) => {
    const value = itemCatalog[inst.itemId]?.valueCp;
    return value ? sum + inst.quantity * value : sum;
  }, 0);
}

// Équivalent client de systems/dnd5e/currency.js#normalizeCostToCp — utilisé
// pour afficher/comparer les prix du panneau boutique (voir plus bas).
function costToCp(cost) {
  const perCp = { cp: 1, sp: 10, gp: 100 };
  return Math.round((cost?.quantity || 0) * (perCp[cost?.unit] ?? 0));
}

function formatCp(cp) {
  if (cp <= 0) return null;
  const parts = [];
  const gp = Math.floor(cp / 100);
  const sp = Math.floor((cp % 100) / 10);
  const remainderCp = cp % 10;
  if (gp) parts.push(`${gp} po`);
  if (sp) parts.push(`${sp} pa`);
  if (remainderCp) parts.push(`${remainderCp} pc`);
  return parts.join(" ");
}

function walletSummary(player) {
  return formatCp(walletValueCp(player));
}

function updateWalletBadge() {
  const badge = document.getElementById(`wallet-badge-${PLAYER_ID}`);
  if (!badge) return;
  const summary = walletSummary(allPlayers[PLAYER_ID]);
  badge.textContent = summary || "";
  badge.hidden = !summary;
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
const ritualCastLabel = document.getElementById("ritual-cast-label");
const ritualCastCheck = document.getElementById("ritual-cast-check");

// Éligibilité à l'incantation rituelle, doublon client de
// server.js#ritualEligible — voir docs/adr/classes/wizard.md chantier 2.
function ritualEligibleClient(me, spellId) {
  if (!me) return false;
  if (me.classId === "wizard" || me.classId === "bard") return (me.knownSpells || []).includes(spellId);
  if (me.classId === "cleric" || me.classId === "druid") return (me.preparedSpells || []).includes(spellId);
  return false;
}

// Sorts connus du joueur courant, résolus dans le catalogue et triés par
// niveau (cantrips inclus, niveau 0) — logique commune au sélecteur d'action
// ci-dessous (qui filtre niveau ≥ 1) et à la fiche de personnage (phase 8,
// tous niveaux).
function knownSpellsSorted() {
  const me = allPlayers[PLAYER_ID];
  // Classes préparantes (Clerc/Druide/Paladin/Magicien) : seuls les sorts
  // préparés sont castables "aujourd'hui", jamais tout le grimoire/toute la
  // liste de classe d'un coup — même distinction que server.js#castableSpellsFor.
  // La liste complète (grimoire/liste de classe) reste visible dans le
  // panneau "Préparation des sorts" de la fiche.
  // Sorts signature (Magicien niveau 20, docs/adr/classes/wizard.md
  // chantier 4) — "toujours considérés comme préparés" RAW, ajoutés en plus
  // de preparedSpells plutôt qu'à sa place, même distinction que
  // server.js#castableSpellsFor (sans ça, un sort signature non manuellement
  // préparé n'apparaîtrait jamais dans ce sélecteur).
  const known =
    me?.classId === "wizard"
      ? [...new Set([...(me?.preparedSpells || []), ...(me?.signatureSpells || [])])]
      : DND5E_PREPARED_CLASSES.has(me?.classId)
        ? me?.preparedSpells || []
        : me?.knownSpells || [];
  // Sorts à volonté accordés par une invocation occulte (Occultiste, phase
  // 19, ex. Armure des ombres -> Mage Armor) : pas dans knownSpells (le
  // serveur les contourne aussi, voir server.js#atWillSpellsFor), mais
  // doivent apparaître ici pour pouvoir être sélectionnés/affichés.
  const atWill = (me?.invocations || [])
    .map((id) => invocationCatalog[id]?.effect)
    .filter((effect) => effect?.type === "at-will-spell")
    .map((effect) => effect.spellId);
  // Initié à la magie (Magic Initiate, phase 20) : castable même pour une
  // classe préparante sans être dans preparedSpells, voir server.js#POST /action.
  const magicInitiateSpell = me?.resources?.magicInitiateCast?.spellId;
  // Incantation rituelle (docs/adr/classes/wizard.md chantier 2) : pour le
  // Magicien, un sort rituel du grimoire reste castable même non préparé —
  // sans cet ajout, il n'apparaîtrait même pas dans le sélecteur une fois
  // `known` restreint aux sorts préparés ci-dessus. Sans objet pour les
  // autres classes préparantes (Clerc/Druide : rituel seulement si préparé,
  // donc déjà inclus dans `known`).
  const ritualGrimoireSpells =
    me?.classId === "wizard" ? (me?.knownSpells || []).filter((id) => spellCatalog[id]?.ritual) : [];
  const ids = [
    ...new Set([...known, ...atWill, ...(magicInitiateSpell ? [magicInitiateSpell] : []), ...ritualGrimoireSpells]),
  ];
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
  // spellCatalog peut se charger après le premier rendu de la barre d'action
  // (fetch async, voir spellCatalogReady) — sans cet appel, les tuiles de
  // sort (une par sort connu, voir renderActionBar) resteraient vides
  // jusqu'au prochain hp_update/combat_update fortuit.
  renderActionBar();
}

// --- Métamagie (Ensorceleur, docs/adr/classes/sorcerer.md chantier 2) ------
// Rides aux côtés de spellId (modifie le sort lancé, ne le remplace pas) —
// pas dans le groupe mutuellement exclusif des actions structurées. Sort
// jumelé ajoute un sélecteur de 2e cible (monstre), rempli comme les autres
// cibles de monstre de ce formulaire (offhandAttackSelect...).
const metamagicSelect = document.getElementById("metamagic-select");
const metamagicTwinTargetSelect = document.getElementById("metamagic-twin-target-select");

function populateMetamagicSelect() {
  const me = allPlayers[PLAYER_ID];
  const known = me?.knownMetamagic || [];
  const isEligible = me?.classId === "sorcerer" && known.length > 0;
  metamagicSelect.hidden = !isEligible;
  if (!isEligible) return;
  const previousValue = metamagicSelect.value;
  metamagicSelect.innerHTML = '<option value="">— Métamagie —</option>';
  for (const id of known) {
    const opt = document.createElement("option");
    opt.value = id;
    opt.textContent = METAMAGIC_LABELS[id] || id;
    metamagicSelect.appendChild(opt);
  }
  if ([...metamagicSelect.options].some((o) => o.value === previousValue)) metamagicSelect.value = previousValue;
  populateMetamagicTwinTargetSelect();
}

function populateMetamagicTwinTargetSelect() {
  const isTwinned = metamagicSelect.value === "twinned-spell";
  const isCombatActive = !!combatState?.active;
  metamagicTwinTargetSelect.hidden = !isTwinned || !isCombatActive;
  if (!isTwinned || !isCombatActive) return;
  const previousValue = metamagicTwinTargetSelect.value;
  metamagicTwinTargetSelect.innerHTML = '<option value="">— 2e cible —</option>';
  for (const p of combatState.participants) {
    if (p.kind !== "monster" || p.hp <= 0) continue;
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = p.name;
    metamagicTwinTargetSelect.appendChild(opt);
  }
  if ([...metamagicTwinTargetSelect.options].some((o) => o.value === previousValue)) {
    metamagicTwinTargetSelect.value = previousValue;
  }
}
metamagicSelect.addEventListener("change", populateMetamagicTwinTargetSelect);

// Niveaux d'emplacement proposés pour le sort sélectionné : de son niveau de
// base à 9 (surclassement autorisé), sans filtrer sur les emplacements
// réellement possédés — le serveur reste seul juge de la disponibilité
// (affichage des emplacements restants hors périmètre, voir phase 8). Un
// cantrip (niveau 0) ne consomme aucun emplacement : le sélecteur reste
// désactivé, aucune option de niveau à choisir.
function updateSlotSelect() {
  const spell = spellCatalog[spellSelect.value];
  // Incantation rituelle (docs/adr/classes/wizard.md chantier 2) : case à
  // cocher visible seulement si le sort sélectionné est marqué `ritual` ET
  // castable en rituel par ce personnage précis (grimoire pour le Magicien,
  // préparé pour Clerc/Druide, connu pour le Barde).
  const canRitual = !!spell && spell.ritual === true && ritualEligibleClient(allPlayers[PLAYER_ID], spell.index);
  ritualCastLabel.hidden = !canRitual;
  if (!canRitual) ritualCastCheck.checked = false;

  slotSelect.innerHTML = "";
  slotSelect.disabled = !spell || spell.level === 0 || ritualCastCheck.checked;
  if (!spell || spell.level === 0) return;
  for (let n = spell.level; n <= 9; n++) {
    const opt = document.createElement("option");
    opt.value = n;
    opt.textContent = `Niveau ${n}`;
    slotSelect.appendChild(opt);
  }
}

spellSelect.addEventListener("change", updateSlotSelect);
ritualCastCheck.addEventListener("change", updateSlotSelect);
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
  const isPaladin = isActionVisible("smite", me, combatState);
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

// --- Conscience aiguë (Primeval Awareness, Rôdeur niv. 3+, docs/adr/classes/
// ranger.md) — consomme l'action (même groupe mutuellement exclusif que
// Châtiment Divin/Conduit Divin/etc.), décompte un emplacement de sort de
// Rôdeur ; la réponse elle-même reste narrative (MJ), aucun résultat
// mécanique vérifié côté client.
const primevalAwarenessSelect = document.getElementById("primeval-awareness-select");

function populatePrimevalAwarenessSelect() {
  const me = allPlayers[PLAYER_ID];
  const isEligibleRanger = isActionVisible("primeval-awareness", me, combatState);
  primevalAwarenessSelect.hidden = !isEligibleRanger;
  primevalAwarenessSelect.innerHTML = '<option value="">— Conscience aiguë —</option>';
  if (!isEligibleRanger) return;
  Object.entries(me.resources || {})
    .filter(([key, r]) => key.startsWith("spellSlot") && r.max > 0)
    .sort((a, b) => parseInt(a[0].slice(9), 10) - parseInt(b[0].slice(9), 10))
    .forEach(([key, r]) => {
      const tier = parseInt(key.slice(9), 10);
      const opt = document.createElement("option");
      opt.value = tier;
      opt.textContent = `Conscience aiguë — emplacement niv. ${tier} (${r.current}/${r.max})`;
      primevalAwarenessSelect.appendChild(opt);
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
  const isPaladin = isActionVisible("lay-on-hands", me, combatState);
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

// --- Conduit Divin (Clerc, phase 14 + docs/adr/classes/cleric.md point 3) --
// Sélecteur d'effet (Renvoi des morts-vivants toujours ; Préserver la vie
// réservé à la sous-classe Vie) — envoyé comme objet `{ effect, targets? }`
// (voir server.js POST /action). Simplification assumée par rapport au RAW
// strict : Préserver la vie cible UN allié par invocation (comme Apposition
// des mains) plutôt qu'une répartition libre entre plusieurs cibles en un
// seul jet — cohérent avec le reste de l'UI de ce formulaire (pas de liste
// dynamique multi-lignes ailleurs), le serveur plafonne quand même chaque
// cible à la moitié de son maximum de PV.
const channelDivinitySelect = document.getElementById("channel-divinity-select");
const preserveLifeTargetSelect = document.getElementById("preserve-life-target-select");
const preserveLifeAmountInput = document.getElementById("preserve-life-amount-input");

function populateChannelDivinitySelect() {
  const me = allPlayers[PLAYER_ID];
  const isCleric = isActionVisible("channel-divinity", me, combatState);
  const isLife = me?.subclass === "life";
  channelDivinitySelect.hidden = !isCleric;
  preserveLifeTargetSelect.hidden = !isCleric || channelDivinitySelect.value !== "preserve-life";
  preserveLifeAmountInput.hidden = !isCleric || channelDivinitySelect.value !== "preserve-life";
  if (!isCleric) return;
  const pool = me.resources?.channelDivinity;
  const previousValue = channelDivinitySelect.value;
  channelDivinitySelect.innerHTML = '<option value="">— Conduit Divin —</option><option value="turn-undead">Renvoi des morts-vivants</option>';
  if (isLife) {
    const opt = document.createElement("option");
    opt.value = "preserve-life";
    opt.textContent = "Préserver la vie";
    channelDivinitySelect.appendChild(opt);
  }
  channelDivinitySelect.disabled = !pool || pool.current <= 0;
  channelDivinitySelect.title = `Conduit Divin (${pool?.current ?? 0}/${pool?.max ?? 0} charges restantes)`;
  if ([...channelDivinitySelect.options].some((o) => o.value === previousValue)) {
    channelDivinitySelect.value = previousValue;
  }

  const budget = 5 * (me.level ?? 1);
  preserveLifeTargetSelect.innerHTML = '<option value="">— Cible —</option>';
  Object.entries(allPlayers)
    .filter(([, p]) => p.alive)
    .forEach(([id, p]) => {
      const opt = document.createElement("option");
      opt.value = id;
      opt.textContent = id === PLAYER_ID ? `${p.name} (soi-même)` : p.name;
      preserveLifeTargetSelect.appendChild(opt);
    });
  preserveLifeAmountInput.max = budget;
  preserveLifeAmountInput.title = `Préserver la vie — PV à restaurer (budget ${budget}, plafonné à la moitié des PV max de la cible)`;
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
  hideBonusActionLabel.hidden = !isActionVisible("hide", me, combatState);
}

// --- Second souffle (Guerrier, docs/adr/classes/fighter.md chantier 1) -----
// Action bonus, même registre que Se cacher ci-dessus — case simple, 1
// utilisation par repos court/long (resources.secondWind).
const secondWindLabel = document.getElementById("second-wind-label");
const secondWindCheck = document.getElementById("second-wind-check");

function populateSecondWindCheckbox() {
  const me = allPlayers[PLAYER_ID];
  const isFighter = isActionVisible("second-wind", me, combatState);
  secondWindLabel.hidden = !isFighter;
  if (!isFighter) return;
  const pool = me.resources?.secondWind;
  secondWindCheck.disabled = !pool || pool.current <= 0;
  secondWindLabel.title = `Second souffle (${pool?.current ?? 0}/${pool?.max ?? 0} — 1d10 + niveau PV)`;
}

// --- Action Surge (Guerrier, docs/adr/classes/fighter.md chantier 2) -------
// Déclaration libre (comme Attaque téméraire) : pas une action structurée ni
// une action bonus. Désactivée si déjà utilisée ce tour-ci (combatState,
// même garde que server.js#actionSurgeUsedThisTurn), même avec des charges
// restantes (RAW, niveau 17+).
const actionSurgeLabel = document.getElementById("action-surge-label");
const actionSurgeCheck = document.getElementById("action-surge-check");

function populateActionSurgeCheckbox() {
  const me = allPlayers[PLAYER_ID];
  const isFighter = isActionVisible("action-surge", me, combatState);
  actionSurgeLabel.hidden = !isFighter;
  if (!isFighter) return;
  const pool = me.resources?.actionSurges;
  actionSurgeCheck.disabled = !pool || pool.current <= 0 || !!combatState?.actionSurgeUsedThisTurn;
  actionSurgeLabel.title = `Action Surge (${pool?.current ?? 0}/${pool?.max ?? 0} charges restantes)`;
}

// --- Attaque téméraire (Barbare, docs/adr/classes/barbarian.md point 2) ----
// Pas une action bonus : une déclaration libre au moment d'une attaque
// normale, sans coût — case visible dès le niveau 2.
const recklessAttackLabel = document.getElementById("reckless-attack-label");
const recklessAttackCheck = document.getElementById("reckless-attack-check");

function populateRecklessAttackCheckbox() {
  const me = allPlayers[PLAYER_ID];
  recklessAttackLabel.hidden = !isActionVisible("reckless-attack", me, combatState);
}

// --- Précipité en Enfer (Hurl Through Hell, Occultiste Fiélon niv. 14+,
// docs/adr/classes/warlock.md 2d) — même principe qu'Attaque téméraire :
// déclaration libre sur une attaque normale, décomptée seulement sur un coup
// confirmé touché (voir gm.js#resolvePlayerAttack).
const hurlThroughHellLabel = document.getElementById("hurl-through-hell-label");
const hurlThroughHellCheck = document.getElementById("hurl-through-hell-check");

function populateHurlThroughHellCheckbox() {
  const me = allPlayers[PLAYER_ID];
  const isEligible = isActionVisible("hurl-through-hell", me, combatState);
  const pool = me?.resources?.hurlThroughHell;
  hurlThroughHellLabel.hidden = !isEligible;
  if (!isEligible) return;
  hurlThroughHellCheck.disabled = !pool || pool.current <= 0;
  hurlThroughHellLabel.title = `Précipité en Enfer (${pool?.current ?? 0}/${pool?.max ?? 0} charge) — sur un coup touché, 10d10 dégâts psychiques (sauf contre un fiélon)`;
}

// --- Inspiration bardique (Barde, docs/adr/classes/bard.md chantier D1) ----
// Action bonus à cible (comme Apposition des mains) — sélecteur de cible,
// même registre bonusAction que "Se cacher"/"Reprendre forme humaine".
const bardicInspirationSelect = document.getElementById("bardic-inspiration-select");

function populateBardicInspirationSelect() {
  const me = allPlayers[PLAYER_ID];
  const pool = me?.resources?.bardicInspiration;
  const isEligibleBard = isActionVisible("bardic-inspiration", me, combatState);
  bardicInspirationSelect.hidden = !isEligibleBard;
  if (!isEligibleBard) return;
  const previousValue = bardicInspirationSelect.value;
  bardicInspirationSelect.innerHTML = '<option value="">— Inspiration bardique —</option>';
  Object.entries(allPlayers)
    .filter(([, p]) => p.alive)
    .forEach(([id, p]) => {
      const opt = document.createElement("option");
      opt.value = id;
      opt.textContent = id === PLAYER_ID ? `${p.name} (soi-même)` : p.name;
      bardicInspirationSelect.appendChild(opt);
    });
  bardicInspirationSelect.title = `Inspiration bardique (action bonus) — ${pool.current}/${pool.max} charges restantes`;
  if ([...bardicInspirationSelect.options].some((o) => o.value === previousValue)) {
    bardicInspirationSelect.value = previousValue;
  }
}

// --- Toucher purificateur (Paladin niv. 14+, docs/adr/classes/paladin.md) --
// Consomme l'action (comme Conduit Divin/Contre-chant ci-dessous) : sélecteur
// de cible (soi-même ou allié — aucune notion de consentement modélisée),
// puis sélecteur d'effet actif sur cette cible (rempli dynamiquement depuis
// combatState, pas de catalogue serveur dédié).
const cleansingTouchTargetSelect = document.getElementById("cleansing-touch-target-select");
const cleansingTouchEffectSelect = document.getElementById("cleansing-touch-effect-select");

function populateCleansingTouchSelect() {
  const me = allPlayers[PLAYER_ID];
  const isEligible = isActionVisible("cleansing-touch", me, combatState);
  cleansingTouchTargetSelect.hidden = !isEligible;
  cleansingTouchEffectSelect.hidden = !isEligible;
  if (!isEligible) return;
  const previousValue = cleansingTouchTargetSelect.value;
  cleansingTouchTargetSelect.innerHTML = '<option value="">— Toucher purificateur —</option>';
  for (const p of combatState.participants) {
    if (p.kind !== "player" || p.hp <= 0) continue;
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = p.id === PLAYER_ID ? `${p.name} (soi-même)` : p.name;
    cleansingTouchTargetSelect.appendChild(opt);
  }
  if ([...cleansingTouchTargetSelect.options].some((o) => o.value === previousValue)) {
    cleansingTouchTargetSelect.value = previousValue;
  }
  populateCleansingTouchEffectSelect();
}

function populateCleansingTouchEffectSelect() {
  const previousValue = cleansingTouchEffectSelect.value;
  cleansingTouchEffectSelect.innerHTML = '<option value="">— Effet —</option>';
  const targetParticipant = combatState?.participants?.find((p) => p.id === cleansingTouchTargetSelect.value);
  for (const effect of targetParticipant?.activeEffects || []) {
    const opt = document.createElement("option");
    opt.value = effect.id;
    opt.textContent = effect.label || effect.id;
    cleansingTouchEffectSelect.appendChild(opt);
  }
  if ([...cleansingTouchEffectSelect.options].some((o) => o.value === previousValue)) {
    cleansingTouchEffectSelect.value = previousValue;
  }
}
cleansingTouchTargetSelect.addEventListener("change", () => {
  populateCleansingTouchEffectSelect();
  if (cleansingTouchTargetSelect.value) clearStructuredActionFields("cleansingTouch");
});

// --- Contre-chant (Barde, docs/adr/classes/bard.md chantier F) -------------
// Consomme l'action (comme Conduit Divin) : case simple, mutuellement
// exclusive avec les autres champs structurés via clearStructuredActionFields.
const countercharmLabel = document.getElementById("countercharm-label");
const countercharmCheck = document.getElementById("countercharm-check");

function populateCountercharmCheckbox() {
  const me = allPlayers[PLAYER_ID];
  countercharmLabel.hidden = !isActionVisible("countercharm", me, combatState);
}

// --- Attaque à l'arme secondaire (Two-Weapon Fighting, docs/adr/classes/
// fighter.md chantier 5, prérequis transversal) -----------------------------
// Disponible à TOUTE classe maniant deux armes légères (voir bonus-actions.js
// #offhand-attack), cible un monstre vivant du combat — contrairement aux
// autres sélecteurs de cible de ce formulaire, tous des alliés jusqu'ici.
const offhandAttackSelect = document.getElementById("offhand-attack-select");

async function populateOffhandAttackSelect() {
  const me = allPlayers[PLAYER_ID];
  if (!me || !combatState?.active) {
    offhandAttackSelect.hidden = true;
    return;
  }
  await itemCatalogReady;
  const isEligible = isActionVisible("offhand-attack", me, combatState);
  offhandAttackSelect.hidden = !isEligible;
  if (!isEligible) return;
  const previousValue = offhandAttackSelect.value;
  offhandAttackSelect.innerHTML = '<option value="">— Attaque secondaire —</option>';
  for (const p of combatState.participants) {
    if (p.kind !== "monster" || p.hp <= 0) continue;
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = p.name;
    offhandAttackSelect.appendChild(opt);
  }
  if ([...offhandAttackSelect.options].some((o) => o.value === previousValue)) offhandAttackSelect.value = previousValue;
}

// --- Arts martiaux — frappe bonus / Rafale de coups (Moine, docs/adr/classes/
// monk.md points 1 et 2) --------------------------------------------------
// Deux sélecteurs de cible distincts (même principe qu'Attaque à l'arme
// secondaire ci-dessus) : la frappe bonus est gratuite, Rafale de coups
// coûte 1 Ki (2 frappes). Mutuellement exclusifs entre eux via l'unique
// emplacement d'action bonus par tour (bonusActionUsedThisTurn), pas besoin
// de garde JS supplémentaire.
const martialArtsStrikeSelect = document.getElementById("martial-arts-strike-select");
const flurryOfBlowsSelect = document.getElementById("flurry-of-blows-select");

function populateMonkStrikeSelects() {
  const me = allPlayers[PLAYER_ID];
  martialArtsStrikeSelect.hidden = !isActionVisible("martial-arts-strike", me, combatState);
  flurryOfBlowsSelect.hidden = !isActionVisible("flurry-of-blows", me, combatState);
  for (const select of [martialArtsStrikeSelect, flurryOfBlowsSelect]) {
    if (select.hidden) continue;
    const previousValue = select.value;
    const placeholder = select.id === "martial-arts-strike-select" ? "— Frappe bonus —" : "— Rafale de coups —";
    select.innerHTML = `<option value="">${placeholder}</option>`;
    for (const p of combatState.participants) {
      if (p.kind !== "monster" || p.hp <= 0) continue;
      const opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = p.name;
      select.appendChild(opt);
    }
    if ([...select.options].some((o) => o.value === previousValue)) select.value = previousValue;
  }
}

// --- Défense patiente / Pas du vent (Moine, docs/adr/classes/monk.md
// chantier 2) — actions bonus sans cible, 1 Ki chacune. -------------------
const patientDefenseLabel = document.getElementById("patient-defense-label");
const patientDefenseCheck = document.getElementById("patient-defense-check");
const stepOfTheWindLabel = document.getElementById("step-of-the-wind-label");
const stepOfTheWindCheck = document.getElementById("step-of-the-wind-check");

function populateMonkNoTargetBonusActions() {
  const me = allPlayers[PLAYER_ID];
  patientDefenseLabel.hidden = !isActionVisible("patient-defense", me, combatState);
  stepOfTheWindLabel.hidden = !isActionVisible("step-of-the-wind", me, combatState);
}

// --- Flexible Casting (Ensorceleur, docs/adr/classes/sorcerer.md chantier 1)
// --- migré depuis /create-spell-slot vers le registre bonusAction : deux
// sélecteurs de niveau d'emplacement (création coûte des points, conversion
// en rend) — mêmes paliers que le sélecteur de sort, sans filtrer sur le
// solde réel (le serveur reste seul juge).
const createSpellSlotSelect = document.getElementById("create-spell-slot-select");
const convertSpellSlotSelect = document.getElementById("convert-spell-slot-select");

function populateFlexibleCastingSelects() {
  const me = allPlayers[PLAYER_ID];
  const isSorcerer = isActionVisible("create-spell-slot", me, combatState);
  createSpellSlotSelect.hidden = !isSorcerer;
  convertSpellSlotSelect.hidden = !isSorcerer;
  if (!isSorcerer) return;
  const pointsPrevious = createSpellSlotSelect.value;
  createSpellSlotSelect.innerHTML = '<option value="">— Créer un emplacement —</option>';
  for (let tier = 1; tier <= 5; tier++) {
    const opt = document.createElement("option");
    opt.value = tier;
    opt.textContent = `Créer — emplacement niv. ${tier}`;
    createSpellSlotSelect.appendChild(opt);
  }
  if ([...createSpellSlotSelect.options].some((o) => o.value === pointsPrevious)) createSpellSlotSelect.value = pointsPrevious;

  const convertPrevious = convertSpellSlotSelect.value;
  convertSpellSlotSelect.innerHTML = '<option value="">— Convertir un emplacement —</option>';
  Object.entries(me.resources || {})
    .filter(([key, r]) => key.startsWith("spellSlot") && r.max > 0)
    .sort((a, b) => parseInt(a[0].slice(9), 10) - parseInt(b[0].slice(9), 10))
    .forEach(([key, r]) => {
      const tier = parseInt(key.slice(9), 10);
      const opt = document.createElement("option");
      opt.value = tier;
      opt.textContent = `Convertir — emplacement niv. ${tier} (${r.current}/${r.max})`;
      convertSpellSlotSelect.appendChild(opt);
    });
  if ([...convertSpellSlotSelect.options].some((o) => o.value === convertPrevious)) convertSpellSlotSelect.value = convertPrevious;
}

// --- Forme sauvage (Druide, docs/adr/classes/druid.md) ----------------------
// Activation : champ structuré wildShapeActivate, au même niveau que
// spellId/smiteSlotLevel/layOnHands/channelDivinity (consomme l'action du
// tour, RAW). Reprise de forme humaine : action bonus gratuite, même registre
// que "Se cacher" ci-dessus.
const wildShapeSelect = document.getElementById("wild-shape-select");
const wildShapeRevertLabel = document.getElementById("wild-shape-revert-label");
const wildShapeRevertCheck = document.getElementById("wild-shape-revert-check");

// Catalogue chargé à la demande (dépend du niveau, contrairement à
// spellCatalog/itemCatalog chargés une fois pour toutes) — mis en cache par
// niveau pour ne pas re-fetcher à chaque hp_update tant que le niveau n'a pas
// changé (montée de niveau).
let wildShapeFormsCache = { level: null, forms: [] };

async function populateWildShapeSelect() {
  const me = allPlayers[PLAYER_ID];
  const canActivate = isActionVisible("wild-shape", me, combatState);
  wildShapeSelect.hidden = !canActivate;
  wildShapeRevertLabel.hidden = !isActionVisible("wild-shape-revert", me, combatState);
  if (!canActivate) return;
  if (wildShapeFormsCache.level !== me.level) {
    try {
      const forms = await fetch(`/api/wild-shape-forms?level=${me.level}`).then((r) => r.json());
      wildShapeFormsCache = { level: me.level, forms };
    } catch {
      return; // catalogue indisponible — le sélecteur reste sur son état précédent
    }
  }
  const previousValue = wildShapeSelect.value;
  wildShapeSelect.innerHTML = '<option value="">— Forme sauvage —</option>';
  for (const form of wildShapeFormsCache.forms) {
    const opt = document.createElement("option");
    opt.value = form.id;
    opt.textContent = `${form.name} (DD ${form.challengeRating}, ${form.hitPoints} PV)`;
    wildShapeSelect.appendChild(opt);
  }
  if ([...wildShapeSelect.options].some((o) => o.value === previousValue)) wildShapeSelect.value = previousValue;
}

// Un seul champ d'action structurée à la fois (sort / Châtiment Divin /
// Apposition des mains / Conduit Divin / Forme sauvage) — imposé aussi côté
// serveur, ces listeners ne sont qu'un confort d'UX qui évite un rejet 400
// évitable.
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
  if (except !== "channelDivinity") {
    channelDivinitySelect.value = "";
    preserveLifeTargetSelect.value = "";
    preserveLifeAmountInput.value = "";
    preserveLifeTargetSelect.hidden = true;
    preserveLifeAmountInput.hidden = true;
  }
  if (except !== "wildShape") wildShapeSelect.value = "";
  if (except !== "countercharm") countercharmCheck.checked = false;
  if (except !== "cleansingTouch") {
    cleansingTouchTargetSelect.value = "";
    populateCleansingTouchEffectSelect();
  }
  if (except !== "primevalAwareness") primevalAwarenessSelect.value = "";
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
channelDivinitySelect.addEventListener("change", () => {
  const isPreserveLife = channelDivinitySelect.value === "preserve-life";
  preserveLifeTargetSelect.hidden = !isPreserveLife;
  preserveLifeAmountInput.hidden = !isPreserveLife;
  if (channelDivinitySelect.value) clearStructuredActionFields("channelDivinity");
});
wildShapeSelect.addEventListener("change", () => {
  if (wildShapeSelect.value) clearStructuredActionFields("wildShape");
});
countercharmCheck.addEventListener("change", () => {
  if (countercharmCheck.checked) clearStructuredActionFields("countercharm");
});
primevalAwarenessSelect.addEventListener("change", () => {
  if (primevalAwarenessSelect.value) clearStructuredActionFields("primevalAwareness");
});

// --- Table de définitions d'actions (docs/adr/UI/01-phase-1-modele-de-donnees-actions.md) ---
// Source unique de vérité pour la visibilité (`visibleWhen`) et le payload
// POST /action (`buildPayload`) de chaque capacité D&D 5E — remplace les ~22
// conditions hidden/pas-hidden et le bloc inline de construction du payload
// qui vivaient jusqu'ici dispersés dans les populate*() ci-dessus et dans le
// handler de soumission. Rendu visuel inchangé à ce stade (Phase 1) : les
// populate*() continuent de construire les listes d'options dynamiques
// (cibles, formes, emplacements) — seules la décision "hidden ou pas" et
// l'assemblage du payload sont centralisées ici.
//
// Hors périmètre assumé de cette table (dépendent d'un choix sœur plutôt que
// du joueur/combat seuls, repliés dans le buildPayload() de leur définition
// parente) : ritual-cast-check/metamagic-select (→ "spell"), preserve-life-*
// (→ "channel-divinity"), cleansing-touch-effect-select (→ "cleansing-touch").

// Attaque à l'arme secondaire (Two-Weapon Fighting) : ouverte à toute classe
// maniant deux armes légères équipées — doublon client de
// systems/dnd5e/bonus-actions.js#equippedWeapons/isLightWeapon.
function hasTwoLightWeaponsEquipped(player) {
  const equipped = (player?.inventory || [])
    .filter((inst) => inst.equipped)
    .map((inst) => itemCatalog[inst.itemId])
    .filter((item) => item?.category === "weapon");
  return equipped.length >= 2 && !!equipped[0]?.weapon?.properties?.includes("Light") && !!equipped[1]?.weapon?.properties?.includes("Light");
}

const ACTION_DEFINITIONS = [
  // --- Groupe "action structurée" (consomme l'action du tour) : au plus une
  // active par envoi (server.js#structuredFieldsCount) — ordre identique à
  // l'ancienne chaîne de const du handler de soumission.
  {
    id: "spell",
    label: "Sort",
    category: "spell",
    chargesPath: null,
    needsTarget: false,
    needsAmount: false,
    extraChoices: ["ritual", "metamagic"],
    visibleWhen: () => true, // jamais masqué aujourd'hui, même sans sort connu
    buildPayload() {
      const spellId = spellSelect.value || undefined;
      if (!spellId) return undefined;
      const selectedSpell = spellCatalog[spellId];
      const ritual = !ritualCastLabel.hidden && ritualCastCheck.checked ? true : undefined;
      const slotLevel = selectedSpell && selectedSpell.level >= 1 && !ritual ? parseInt(slotSelect.value, 10) : undefined;
      const metamagic = metamagicSelect.value
        ? metamagicSelect.value === "twinned-spell" && metamagicTwinTargetSelect.value
          ? { id: metamagicSelect.value, extraTargetId: metamagicTwinTargetSelect.value }
          : metamagicSelect.value === "twinned-spell"
            ? undefined // Sort jumelé nécessite une 2e cible choisie
            : { id: metamagicSelect.value }
        : undefined;
      return { spellId, slotLevel, ritual, metamagic };
    },
  },
  {
    id: "smite",
    label: "Châtiment Divin",
    category: "resource",
    chargesPath: null,
    needsTarget: false,
    needsAmount: false,
    // Palier d'emplacement à dépenser — pas un simple booléen, un sous-choix
    // (voir #smite-select) ; corrigé en phase 2, oublié en phase 1 (la table
    // n'était alors consultée que pour hidden/pas-hidden, jamais pour ce
    // champ, l'incohérence était inoffensive jusqu'ici).
    extraChoices: ["slotLevel"],
    visibleWhen: (player) => player?.classId === "paladin",
    buildPayload() {
      return smiteSelect.value ? { smiteSlotLevel: parseInt(smiteSelect.value, 10) } : undefined;
    },
  },
  {
    id: "lay-on-hands",
    label: "Apposition des mains",
    category: "resource",
    chargesPath: "resources.layOnHands",
    needsTarget: true,
    needsAmount: true,
    extraChoices: [],
    visibleWhen: (player) => player?.classId === "paladin",
    buildPayload() {
      const targetId = lohTargetSelect.value;
      const amount = lohAmountInput.value ? parseInt(lohAmountInput.value, 10) : undefined;
      return targetId && amount ? { layOnHands: { targetId, amount } } : undefined;
    },
  },
  {
    id: "channel-divinity",
    label: "Conduit Divin",
    category: "resource",
    chargesPath: "resources.channelDivinity",
    needsTarget: false,
    needsAmount: false,
    extraChoices: ["preserve-life-target", "preserve-life-amount"],
    visibleWhen: (player) => player?.classId === "cleric",
    buildPayload() {
      const effect = channelDivinitySelect.value;
      if (effect === "turn-undead") return { channelDivinity: { effect: "turn-undead" } };
      if (effect === "preserve-life") {
        const targetId = preserveLifeTargetSelect.value;
        const amount = preserveLifeAmountInput.value ? parseInt(preserveLifeAmountInput.value, 10) : undefined;
        return targetId && amount
          ? { channelDivinity: { effect: "preserve-life", targets: [{ id: targetId, amount }] } }
          : undefined;
      }
      return undefined;
    },
  },
  {
    id: "wild-shape",
    label: "Forme sauvage",
    category: "resource",
    chargesPath: "resources.wildShape",
    needsTarget: true,
    needsAmount: false,
    extraChoices: [],
    visibleWhen: (player) => player?.classId === "druid" && (player?.resources?.wildShape?.max ?? 0) > 0 && !player?.wildShapeForm,
    buildPayload() {
      return wildShapeSelect.value ? { wildShapeActivate: { monsterId: wildShapeSelect.value } } : undefined;
    },
  },
  {
    id: "countercharm",
    label: "Contre-chant",
    category: "passive",
    chargesPath: null,
    needsTarget: false,
    needsAmount: false,
    extraChoices: [],
    visibleWhen: (player) => player?.classId === "bard" && (player?.level ?? 1) >= 6,
    buildPayload() {
      return countercharmCheck.checked ? { countercharm: true } : undefined;
    },
  },
  {
    id: "cleansing-touch",
    label: "Toucher purificateur",
    category: "resource",
    chargesPath: "resources.cleansingTouch",
    needsTarget: true,
    needsAmount: false,
    extraChoices: ["effect"],
    visibleWhen: (player, combatState) =>
      player?.classId === "paladin" &&
      (player?.level ?? 1) >= 14 &&
      (player?.resources?.cleansingTouch?.current ?? 0) > 0 &&
      !!combatState?.active,
    buildPayload() {
      const targetId = cleansingTouchTargetSelect.value;
      const effectId = cleansingTouchEffectSelect.value;
      return targetId && effectId ? { cleansingTouch: { targetId, effectId } } : undefined;
    },
  },
  {
    id: "primeval-awareness",
    label: "Conscience aiguë",
    category: "resource",
    chargesPath: null,
    needsTarget: false,
    needsAmount: false,
    // Même correction que "smite" ci-dessus — palier d'emplacement à choisir.
    extraChoices: ["slotLevel"],
    visibleWhen: (player) => player?.classId === "ranger" && (player?.level ?? 1) >= 3,
    buildPayload() {
      return primevalAwarenessSelect.value
        ? { primevalAwareness: { slotLevel: parseInt(primevalAwarenessSelect.value, 10) } }
        : undefined;
    },
  },

  // --- Groupe "action bonus" : au plus une active par envoi (un seul
  // emplacement d'action bonus par tour) — ordre identique à l'ancienne
  // chaîne ternaire du handler de soumission.
  {
    id: "hide",
    label: "Se cacher",
    category: "passive",
    chargesPath: null,
    needsTarget: false,
    needsAmount: false,
    extraChoices: [],
    visibleWhen: (player) =>
      (player?.classId === "rogue" && (player?.level ?? 1) >= 2) || (player?.classId === "ranger" && (player?.level ?? 1) >= 14),
    buildPayload() {
      return hideBonusActionCheck.checked ? { bonusAction: { id: "hide" } } : undefined;
    },
  },
  {
    id: "wild-shape-revert",
    label: "Reprendre forme humaine",
    category: "passive",
    chargesPath: null,
    needsTarget: false,
    needsAmount: false,
    extraChoices: [],
    visibleWhen: (player) => !!player?.wildShapeForm,
    buildPayload() {
      return wildShapeRevertCheck.checked ? { bonusAction: { id: "wild-shape-revert" } } : undefined;
    },
  },
  {
    id: "bardic-inspiration",
    label: "Inspiration bardique",
    category: "resource",
    chargesPath: "resources.bardicInspiration",
    needsTarget: true,
    needsAmount: false,
    extraChoices: [],
    visibleWhen: (player) => player?.classId === "bard" && (player?.resources?.bardicInspiration?.max ?? 0) > 0,
    buildPayload() {
      return bardicInspirationSelect.value
        ? { bonusAction: { id: "bardic-inspiration", targetId: bardicInspirationSelect.value } }
        : undefined;
    },
  },
  {
    id: "second-wind",
    label: "Second souffle",
    category: "resource",
    chargesPath: "resources.secondWind",
    needsTarget: false,
    needsAmount: false,
    extraChoices: [],
    visibleWhen: (player) => player?.classId === "fighter",
    buildPayload() {
      return secondWindCheck.checked ? { bonusAction: { id: "second-wind" } } : undefined;
    },
  },
  {
    id: "offhand-attack",
    label: "Attaque à l'arme secondaire",
    category: "weapon",
    chargesPath: null,
    needsTarget: true,
    needsAmount: false,
    extraChoices: [],
    visibleWhen: (player, combatState) => !!combatState?.active && hasTwoLightWeaponsEquipped(player),
    buildPayload() {
      return offhandAttackSelect.value
        ? { bonusAction: { id: "offhand-attack", targetId: offhandAttackSelect.value } }
        : undefined;
    },
  },
  {
    id: "martial-arts-strike",
    label: "Frappe à mains nues (Arts martiaux)",
    category: "weapon",
    chargesPath: null,
    needsTarget: true,
    needsAmount: false,
    extraChoices: [],
    visibleWhen: (player, combatState) => player?.classId === "monk" && !!combatState?.active,
    buildPayload() {
      return martialArtsStrikeSelect.value
        ? { bonusAction: { id: "martial-arts-strike", targetId: martialArtsStrikeSelect.value } }
        : undefined;
    },
  },
  {
    id: "flurry-of-blows",
    label: "Rafale de coups",
    category: "resource",
    chargesPath: "resources.ki",
    needsTarget: true,
    needsAmount: false,
    extraChoices: [],
    visibleWhen: (player, combatState) =>
      player?.classId === "monk" && (player?.resources?.ki?.current ?? 0) > 0 && !!combatState?.active,
    buildPayload() {
      return flurryOfBlowsSelect.value
        ? { bonusAction: { id: "flurry-of-blows", targetId: flurryOfBlowsSelect.value } }
        : undefined;
    },
  },
  {
    id: "patient-defense",
    label: "Défense patiente",
    category: "resource",
    chargesPath: "resources.ki",
    needsTarget: false,
    needsAmount: false,
    extraChoices: [],
    visibleWhen: (player) => player?.classId === "monk" && (player?.resources?.ki?.current ?? 0) > 0,
    buildPayload() {
      return patientDefenseCheck.checked ? { bonusAction: { id: "patient-defense" } } : undefined;
    },
  },
  {
    id: "step-of-the-wind",
    label: "Pas du vent",
    category: "resource",
    chargesPath: "resources.ki",
    needsTarget: false,
    needsAmount: false,
    extraChoices: [],
    visibleWhen: (player) => player?.classId === "monk" && (player?.resources?.ki?.current ?? 0) > 0,
    buildPayload() {
      return stepOfTheWindCheck.checked ? { bonusAction: { id: "step-of-the-wind" } } : undefined;
    },
  },
  {
    id: "create-spell-slot",
    label: "Créer un emplacement de sort",
    category: "resource",
    chargesPath: "resources.sorceryPoints",
    needsTarget: false,
    needsAmount: false,
    extraChoices: ["slotLevel"],
    visibleWhen: (player) => player?.classId === "sorcerer" && (player?.level ?? 1) >= 2,
    buildPayload() {
      return createSpellSlotSelect.value
        ? { bonusAction: { id: "create-spell-slot", slotLevel: parseInt(createSpellSlotSelect.value, 10) } }
        : undefined;
    },
  },
  {
    id: "convert-spell-slot",
    label: "Convertir un emplacement en points",
    category: "resource",
    chargesPath: "resources.sorceryPoints",
    needsTarget: false,
    needsAmount: false,
    extraChoices: ["slotLevel"],
    visibleWhen: (player) => player?.classId === "sorcerer" && (player?.level ?? 1) >= 2,
    buildPayload() {
      return convertSpellSlotSelect.value
        ? { bonusAction: { id: "convert-spell-slot", slotLevel: parseInt(convertSpellSlotSelect.value, 10) } }
        : undefined;
    },
  },

  // --- Déclarations libres : indépendantes des deux groupes ci-dessus, se
  // combinent avec n'importe quelle action du tour.
  {
    id: "reckless-attack",
    label: "Attaque téméraire",
    category: "passive",
    chargesPath: null,
    needsTarget: false,
    needsAmount: false,
    extraChoices: [],
    standalone: true,
    visibleWhen: (player) => player?.classId === "barbarian" && (player?.level ?? 1) >= 2,
    buildPayload() {
      return recklessAttackCheck.checked ? { recklessAttack: true } : undefined;
    },
  },
  {
    id: "action-surge",
    label: "Action Surge",
    category: "resource",
    chargesPath: "resources.actionSurges",
    needsTarget: false,
    needsAmount: false,
    extraChoices: [],
    standalone: true,
    visibleWhen: (player) => player?.classId === "fighter",
    buildPayload() {
      return actionSurgeCheck.checked ? { actionSurge: true } : undefined;
    },
  },
  {
    id: "hurl-through-hell",
    label: "Précipité en Enfer",
    category: "resource",
    chargesPath: "resources.hurlThroughHell",
    needsTarget: false,
    needsAmount: false,
    extraChoices: [],
    standalone: true,
    visibleWhen: (player) =>
      player?.classId === "warlock" &&
      player?.subclass === "fiend" &&
      (player?.level ?? 1) >= 14 &&
      (player?.resources?.hurlThroughHell?.max ?? 0) > 0,
    buildPayload() {
      return hurlThroughHellCheck.checked ? { hurlThroughHell: true } : undefined;
    },
  },
];

const STRUCTURED_ACTION_ORDER = [
  "spell", "smite", "lay-on-hands", "channel-divinity", "wild-shape", "countercharm", "cleansing-touch", "primeval-awareness",
];
const BONUS_ACTION_ORDER = [
  "hide", "wild-shape-revert", "bardic-inspiration", "second-wind", "offhand-attack",
  "martial-arts-strike", "flurry-of-blows", "patient-defense", "step-of-the-wind",
  "create-spell-slot", "convert-spell-slot",
];

function actionDefinition(id) {
  return ACTION_DEFINITIONS.find((def) => def.id === id) || null;
}

// Vrai si le joueur a accès à cette capacité pour son tour courant (classe,
// niveau, ressources, état de combat) — remplace les conditions hidden
// dispersées, source unique consultée par les populate*() ci-dessus.
function isActionVisible(id, player, combat) {
  const def = actionDefinition(id);
  return !!def && def.visibleWhen(player, combat);
}

// Liste des capacités actuellement disponibles pour le joueur/tour courant —
// équivalent centralisé de la somme des conditions hidden/pas-hidden
// (docs/adr/UI/01-phase-1-modele-de-donnees-actions.md, étape 4).
function computeAvailableActions(player, combatState) {
  return ACTION_DEFINITIONS.filter((def) => def.visibleWhen(player, combatState));
}

// Premier fragment de payload non vide dans une liste ordonnée de
// définitions — reproduit la chaîne de const/ternaires historique du handler
// de soumission (le premier champ renseigné gagne). `undefined` si aucune
// définition du groupe n'est active.
function firstPayloadFragment(ids) {
  for (const id of ids) {
    const payload = actionDefinition(id)?.buildPayload();
    if (payload) return payload;
  }
  return undefined;
}

// Assemble le corps de POST /action à partir de la table de définitions, en
// remplacement de la lecture directe des éléments DOM qui vivait jusqu'ici
// dans le handler de soumission (voir plus bas, form.addEventListener("submit", ...)).
function buildActionPayload() {
  const structured = firstPayloadFragment(STRUCTURED_ACTION_ORDER) || {};
  const bonus = firstPayloadFragment(BONUS_ACTION_ORDER) || {};
  const standalone = ACTION_DEFINITIONS.filter((def) => def.standalone).reduce(
    (acc, def) => Object.assign(acc, def.buildPayload() || {}),
    {},
  );
  return { ...structured, ...bonus, ...standalone };
}

// --- Barre d'action façon BG3 (docs/adr/UI/02-phase-2-structure-barre-action.md) ---
// Construit #action-bar à partir d'ACTION_DEFINITIONS (phase 1) : portrait +
// PV compacts du joueur courant, pips de ressources, grille de slots
// filtrable par catégorie. N'existe/n'est peuplée que sous system-dnd5e —
// masquée et vidée sinon (système léger inchangé). Le rendu de
// #legacy-action-controls (index.html) n'est pas touché ici, seulement
// masqué par CSS pour ce système (voir style.css) : cette barre ne fait que
// pilote en retour les mêmes contrôles DOM, buildActionPayload() (phase 1)
// continue de les lire sans changement.
const actionBarEl = document.getElementById("action-bar");
let actionBarActiveTab = "all";

const CATEGORY_LABELS = { weapon: "Armes", spell: "Sorts", resource: "Ressources", item: "Objets", passive: "Passifs" };
const CATEGORY_ICONS = { weapon: "⚔️", spell: "✨", resource: "🔷", item: "🎒", passive: "🛡️" };

// Définitions jouables au clic direct dans cette phase (aucune cible, aucun
// montant, aucun sous-choix) — le reste ouvre un état "à venir" jusqu'au
// menu de ciblage contextuel (phase 3, docs/adr/UI/03-phase-3-menu-de-ciblage.md).
function isLiveArmable(def) {
  return !def.needsTarget && !def.needsAmount && def.extraChoices.length === 0;
}

// Élément "case à cocher" existant derrière chacune de ces 9 définitions
// (voir index.html#legacy-action-controls) — le clic sur le slot arme/désarme
// cette case plutôt que de la dupliquer, buildActionPayload() (phase 1) la
// lit telle quelle au moment de l'envoi.
const LIVE_ARM_CHECKBOXES = {
  countercharm: () => countercharmCheck,
  hide: () => hideBonusActionCheck,
  "wild-shape-revert": () => wildShapeRevertCheck,
  "second-wind": () => secondWindCheck,
  "patient-defense": () => patientDefenseCheck,
  "step-of-the-wind": () => stepOfTheWindCheck,
  "reckless-attack": () => recklessAttackCheck,
  "action-surge": () => actionSurgeCheck,
  "hurl-through-hell": () => hurlThroughHellCheck,
};

// Lit une charge de ressource ({current,max,...}) depuis un chemin en points
// (ex. "resources.secondWind") — undefined/null à n'importe quelle étape
// renvoie null (pas de badge affiché), jamais d'exception.
function readChargesPath(player, path) {
  if (!path) return null;
  const value = path.split(".").reduce((acc, key) => (acc == null ? undefined : acc[key]), player);
  return value && typeof value.current === "number" ? value : null;
}

// Une tuile par sort connu/préparé plutôt qu'une tuile générique "Sort" —
// la grille paraissait trop vide une fois les ~20 anciens contrôles réduits
// à la seule table de définitions statiques (retour de Nathan). Générées à
// chaque rendu depuis knownSpellsSorted() (même source que l'ancien
// #spell-select) plutôt que statiques dans ACTION_DEFINITIONS : la liste
// change avec le niveau/les sorts préparés, contrairement aux autres
// définitions. `extraChoices` non vide : jamais jouable au clic direct
// (isLiveArmable), toujours via le menu de ciblage (voir openSpellTileMenu),
// même pour un cantrip — l'emplacement/rituel/métamagie restent à confirmer.
function spellSlotTiles(me) {
  if (!me) return [];
  return knownSpellsSorted().map((spell) => ({
    id: `spell:${spell.index}`,
    label: spell.level === 0 ? `${spell.name} (mineur)` : `${spell.name} (niv. ${spell.level})`,
    category: "spell",
    chargesPath: null,
    needsTarget: false,
    needsAmount: false,
    extraChoices: ["slotLevel"],
    isSpellTile: true,
    spellIndex: spell.index,
  }));
}

// Pré-sélectionne le sort de la tuile cliquée dans #spell-select (fait
// tourner les mêmes listeners existants — updateSlotSelect pour
// l'emplacement/rituel, populateMetamagicTwinTargetSelect en cascade) puis
// ouvre le même menu générique que les autres définitions "inertes", avec le
// libellé du sort précis en titre plutôt que le générique "Sort".
function openSpellTileMenu(def, anchorEl) {
  spellSelect.value = def.spellIndex;
  spellSelect.dispatchEvent(new Event("change"));
  openActionMenu({ id: "spell", label: def.label }, anchorEl);
}

// Arme/désarme une définition jouable au clic. Un seul emplacement d'action
// bonus par tour (même règle que server.js#POST /action et
// BONUS_ACTION_DEFINITIONS côté serveur) — désarme les autres définitions du
// groupe bonus avant d'armer la nouvelle. Countercharm (groupe structuré)
// gère déjà sa propre exclusivité via son listener "change" existant
// (clearStructuredActionFields). Attaque téméraire/Action Surge/Précipité en
// Enfer sont des déclarations libres : elles se combinent librement, aucun
// désarmement croisé.
function armLiveAction(id) {
  const getEl = LIVE_ARM_CHECKBOXES[id];
  if (!getEl) return;
  const el = getEl();
  const nowArmed = !el.checked;
  if (nowArmed && BONUS_ACTION_ORDER.includes(id)) {
    for (const otherId of BONUS_ACTION_ORDER) {
      if (otherId === id) continue;
      const otherEl = LIVE_ARM_CHECKBOXES[otherId]?.();
      if (otherEl) otherEl.checked = false;
    }
  }
  el.checked = nowArmed;
  el.dispatchEvent(new Event("change"));
  renderActionBar();
}

function renderActionBar() {
  if (!actionBarEl) return;
  // Un menu de ciblage ouvert a déplacé les <select>/<input> concernés hors
  // de #legacy-action-controls (voir openActionMenu ci-dessous) — reconstruire
  // la grille ici les arracherait du menu. On saute ce rendu tant qu'un menu
  // est ouvert ; closeActionMenu() rappelle renderActionBar() à la fermeture.
  if (openMenuDefId) return;
  const me = allPlayers[PLAYER_ID];
  if (currentSystemId !== "dnd5e" || !me) {
    actionBarEl.hidden = true;
    actionBarEl.innerHTML = "";
    return;
  }
  actionBarEl.hidden = false;

  // "spell" (définition statique générique) retirée au profit d'une tuile
  // par sort connu — voir spellSlotTiles ci-dessus.
  const available = computeAvailableActions(me, combatState).filter((d) => d.id !== "spell");
  const combined = [...spellSlotTiles(me), ...available];
  const defsById = new Map(combined.map((d) => [d.id, d]));
  const categories = [...new Set(combined.map((d) => d.category))];
  if (actionBarActiveTab !== "all" && !categories.includes(actionBarActiveTab)) actionBarActiveTab = "all";
  const shown = actionBarActiveTab === "all" ? combined : combined.filter((d) => d.category === actionBarActiveTab);

  const avatar = me.portraitUrl ? `<img src="${me.portraitUrl}" alt="">` : `<span class="emoji">${me.emoji || "🧙"}</span>`;
  const hpPct = Math.max(0, (me.hp / me.maxHp) * 100);

  // Emplacements de sorts réintégrés dans les pips (exclus jusqu'ici, quand
  // "Sort" n'était qu'une tuile générique — l'économie de charges devient
  // pertinente à lire maintenant qu'il y a une tuile par sort) : triés par
  // palier, après les ressources de classe habituelles.
  const resourceEntries = Object.entries(me.resources || {}).filter(([, r]) => r.max > 0);
  const nonSlotEntries = resourceEntries.filter(([key]) => !key.startsWith("spellSlot"));
  const slotEntries = resourceEntries
    .filter(([key]) => key.startsWith("spellSlot"))
    .sort((a, b) => parseInt(a[0].slice(9), 10) - parseInt(b[0].slice(9), 10));
  const pips = [...nonSlotEntries, ...slotEntries]
    .map(([, r]) => `<span class="action-bar-pip">${r.label} <b>${r.current}/${r.max}</b></span>`)
    .join("");

  const tabs = ["all", ...categories]
    .map((cat) => {
      const label = cat === "all" ? "Tout" : `${CATEGORY_ICONS[cat] || ""} ${CATEGORY_LABELS[cat] || cat}`;
      return `<button type="button" class="action-bar-tab${cat === actionBarActiveTab ? " active" : ""}" data-cat="${cat}">${label}</button>`;
    })
    .join("");

  const slots = shown.length
    ? shown
        .map((def) => {
          const charges = readChargesPath(me, def.chargesPath);
          const badge = charges ? `<span class="slot-charges">${charges.current}</span>` : "";
          const armable = isLiveArmable(def);
          const armed = isDefinitionArmed(def);
          const title = armable ? def.label : `${def.label} — clic pour choisir la cible/le paramètre`;
          return `<button type="button" class="action-bar-slot${armed ? " armed" : ""}${armable ? "" : " inert"}" data-id="${def.id}" title="${title}">
            <span>${CATEGORY_ICONS[def.category] || "•"}</span>
            <span class="slot-label">${def.label}</span>
            ${badge}
          </button>`;
        })
        .join("")
    : '<p class="action-bar-empty">Aucune capacité disponible pour ce tour.</p>';

  actionBarEl.innerHTML = `
    <div class="action-bar-portrait">
      ${avatar}
      <div class="hp-bar"><div class="hp-fill${hpPct < 35 ? " low" : ""}" style="width:${hpPct}%"></div></div>
      <span class="hp-text">${Math.max(0, me.hp)} / ${me.maxHp}</span>
    </div>
    <div class="action-bar-main">
      <div class="action-bar-pips">${pips}</div>
      <div class="action-bar-grid">${slots}</div>
      <div class="action-bar-tabs">${tabs}</div>
    </div>
  `;

  actionBarEl.querySelectorAll(".action-bar-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      actionBarActiveTab = btn.dataset.cat;
      renderActionBar();
    });
  });
  actionBarEl.querySelectorAll(".action-bar-slot").forEach((btn) => {
    btn.addEventListener("click", () => {
      // defsById (fermeture sur ce rendu) plutôt qu'actionDefinition() : les
      // tuiles de sort sont synthétiques, générées à chaque rendu, jamais
      // dans ACTION_DEFINITIONS.
      const def = defsById.get(btn.dataset.id);
      if (!def) return;
      if (def.isSpellTile) openSpellTileMenu(def, btn);
      else if (isLiveArmable(def)) armLiveAction(def.id);
      else openActionMenu(def, btn);
    });
  });
}

// --- Menu de ciblage contextuel (docs/adr/UI/03-phase-3-menu-de-ciblage.md) ---
// Un seul composant réutilisable plutôt qu'un menu par capacité : au clic sur
// un slot "inerte" (needsTarget/needsAmount/extraChoices non vides), les
// contrôles DOM qui portaient déjà cette capacité avant la phase 2 (voir
// index.html#legacy-action-controls, masqués en bloc depuis) sont DÉPLACÉS
// (appendChild, pas clonés) dans une popup positionnée au-dessus du slot —
// ils gardent leurs options déjà peuplées par les populate*() existants
// (inchangés) et leurs listeners (cascade sort→emplacement/rituel→métamagie,
// conduit divin→préserver la vie, etc.), aucune logique de peuplement de
// cible n'est réécrite. "Valider" referme la popup en laissant les valeurs
// choisies en place (buildActionPayload(), phase 1, les relira telles
// quelles) ; "Annuler"/Échap/clic extérieur les efface avant de refermer.
const ACTION_MENU_ELEMENTS = {
  spell: ["spell-select", "ritual-cast-label", "spell-slot-select", "metamagic-select", "metamagic-twin-target-select"],
  smite: ["smite-select"],
  "lay-on-hands": ["loh-target-select", "loh-amount-input"],
  "channel-divinity": ["channel-divinity-select", "preserve-life-target-select", "preserve-life-amount-input"],
  "wild-shape": ["wild-shape-select"],
  "cleansing-touch": ["cleansing-touch-target-select", "cleansing-touch-effect-select"],
  "primeval-awareness": ["primeval-awareness-select"],
  "bardic-inspiration": ["bardic-inspiration-select"],
  "offhand-attack": ["offhand-attack-select"],
  "martial-arts-strike": ["martial-arts-strike-select"],
  "flurry-of-blows": ["flurry-of-blows-select"],
  "create-spell-slot": ["create-spell-slot-select"],
  "convert-spell-slot": ["convert-spell-slot-select"],
};

const legacyControlsContainer = document.getElementById("legacy-action-controls");
let openMenuDefId = null;
let openMenuEl = null;
let actionMenuOutsideClickHandler = null;
let actionMenuEscapeHandler = null;

// Vrai si une définition (jouable au clic ou à menu) a déjà une sélection en
// place — pilote la classe .armed des slots, que la valeur vienne d'une case
// à cocher (phase 2) ou du premier champ de son menu de ciblage (phase 3).
function isDefinitionArmed(def) {
  // Une tuile de sort est armée seulement si #spell-select pointe déjà
  // précisément sur SON sort — pas juste "un sort quelconque est choisi"
  // (sinon toutes les tuiles s'allumeraient ensemble dès qu'une seule est armée).
  if (def.isSpellTile) return spellSelect.value === def.spellIndex;
  const checkboxGetter = LIVE_ARM_CHECKBOXES[def.id];
  if (checkboxGetter) return !!checkboxGetter().checked;
  const elIds = ACTION_MENU_ELEMENTS[def.id];
  if (!elIds || !elIds.length) return false;
  const primary = document.getElementById(elIds[0]);
  return !!(primary && primary.value);
}

function closeActionMenu({ discard = false } = {}) {
  if (!openMenuDefId) return;
  const elIds = ACTION_MENU_ELEMENTS[openMenuDefId] || [];
  const container = legacyControlsContainer;
  for (const id of elIds) {
    const el = document.getElementById(id);
    if (!el) continue;
    if (discard) {
      if (el.tagName === "SELECT") el.value = "";
      else if (el.tagName === "INPUT" && (el.type === "number" || el.type === "text")) el.value = "";
      else if (el.tagName === "INPUT" && el.type === "checkbox") el.checked = false;
    }
    container.appendChild(el);
  }
  if (openMenuEl) openMenuEl.remove();
  openMenuEl = null;
  openMenuDefId = null;
  if (actionMenuOutsideClickHandler) document.removeEventListener("click", actionMenuOutsideClickHandler, true);
  if (actionMenuEscapeHandler) document.removeEventListener("keydown", actionMenuEscapeHandler);
  actionMenuOutsideClickHandler = null;
  actionMenuEscapeHandler = null;
  renderActionBar();
}

function openActionMenu(def, anchorEl) {
  closeActionMenu({ discard: false });
  const elIds = ACTION_MENU_ELEMENTS[def.id];
  if (!elIds || !elIds.length) return;

  const menu = document.createElement("div");
  menu.className = "action-menu";
  const title = document.createElement("h4");
  title.textContent = def.label;
  menu.appendChild(title);
  for (const id of elIds) {
    const el = document.getElementById(id);
    if (el) menu.appendChild(el);
  }

  const actions = document.createElement("div");
  actions.className = "action-menu-actions";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "action-menu-cancel";
  cancelBtn.textContent = "Annuler";
  cancelBtn.addEventListener("click", () => closeActionMenu({ discard: true }));
  const confirmBtn = document.createElement("button");
  confirmBtn.type = "button";
  confirmBtn.className = "action-menu-confirm";
  confirmBtn.textContent = "Valider";
  confirmBtn.addEventListener("click", () => closeActionMenu({ discard: false }));
  actions.appendChild(cancelBtn);
  actions.appendChild(confirmBtn);
  menu.appendChild(actions);

  document.body.appendChild(menu);
  openMenuDefId = def.id;
  openMenuEl = menu;

  // Positionnement au-dessus du slot (inspiré de .item-context-menu/
  // .item-tooltip, voir style.css), repli en dessous si l'espace manque en
  // haut, clampé horizontalement pour rester dans le viewport.
  const rect = anchorEl.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  let top = rect.top - menuRect.height - 8;
  if (top < 8) top = rect.bottom + 8;
  let left = rect.left;
  if (left + menuRect.width > window.innerWidth - 8) left = window.innerWidth - menuRect.width - 8;
  if (left < 8) left = 8;
  menu.style.top = `${top}px`;
  menu.style.left = `${left}px`;

  const firstField = menu.querySelector("select, input");
  if (firstField) firstField.focus();

  actionMenuOutsideClickHandler = (e) => {
    if (!menu.contains(e.target) && e.target !== anchorEl) closeActionMenu({ discard: true });
  };
  actionMenuEscapeHandler = (e) => {
    if (e.key === "Escape") closeActionMenu({ discard: true });
  };
  // setTimeout(...,0) : évite que le clic ayant ouvert le menu (encore en
  // cours de propagation) ne le referme lui-même immédiatement — même
  // technique que openItemContextMenu (game.js).
  setTimeout(() => {
    document.addEventListener("click", actionMenuOutsideClickHandler, true);
    document.addEventListener("keydown", actionMenuEscapeHandler);
  }, 0);
}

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

  // Expertise (Voleur niveau 6, Barde niveaux 3/10, docs/adr/classes/rogue.md)
  // : double bonus de maîtrise sur N compétences déjà maîtrisées, disjointes
  // de celles déjà en Expertise.
  if (pending.expertiseChoiceRequired) {
    const eligible = (me.skillProficiencies || []).filter((id) => !(me.expertiseSkills || []).includes(id));
    const sec = document.createElement("section");
    sec.className = "level-up-section";
    sec.innerHTML = `<h4>Expertise (<span id="lu-expertise-count">0</span> / ${pending.expertiseSlotsToChoose})</h4>`;
    const list = document.createElement("div");
    list.id = "lu-expertise-list";
    list.className = "level-up-checklist";
    for (const skillId of eligible) {
      const skill = DND5E_SKILLS.find((s) => s.id === skillId);
      const label = document.createElement("label");
      label.innerHTML = `<input type="checkbox" value="${skillId}"> ${skill?.name || skillId}`;
      list.appendChild(label);
    }
    list.addEventListener("change", () => {
      const count = list.querySelectorAll('input[type="checkbox"]:checked').length;
      sec.querySelector("#lu-expertise-count").textContent = String(count);
    });
    sec.appendChild(list);
    levelUpContent.appendChild(sec);
  }

  // Ennemi juré (Rôdeur niveaux 6/14, docs/adr/classes/ranger.md) — 1 type
  // par occurrence, disjoint de ceux déjà choisis.
  if (pending.favoredEnemyChoiceRequired) {
    const eligible = Object.entries(FAVORED_ENEMY_LABELS).filter(([id]) => !(me.favoredEnemies || []).includes(id));
    const sec = document.createElement("section");
    sec.className = "level-up-section";
    sec.innerHTML = `<h4>Ennemi juré</h4>`;
    const select = document.createElement("select");
    select.id = "lu-favored-enemy-select";
    for (const [id, label] of eligible) {
      const opt = document.createElement("option");
      opt.value = id;
      opt.textContent = label;
      select.appendChild(opt);
    }
    sec.appendChild(select);
    levelUpContent.appendChild(sec);
  }

  // Métamagie (Ensorceleur niveaux 3/10/17, docs/adr/classes/sorcerer.md
  // chantier 2) — N options par occurrence, disjointes de celles déjà connues.
  if (pending.metamagicChoiceRequired) {
    const eligible = Object.entries(METAMAGIC_LABELS).filter(([id]) => !(me.knownMetamagic || []).includes(id));
    const sec = document.createElement("section");
    sec.className = "level-up-section";
    sec.innerHTML = `<h4>Métamagie (<span id="lu-metamagic-count">0</span> / ${pending.metamagicSlotsToChoose})</h4>`;
    const list = document.createElement("div");
    list.id = "lu-metamagic-list";
    list.className = "level-up-checklist";
    for (const [id, label] of eligible) {
      const l = document.createElement("label");
      l.innerHTML = `<input type="checkbox" value="${id}"> ${label}`;
      list.appendChild(l);
    }
    list.addEventListener("change", () => {
      const count = list.querySelectorAll('input[type="checkbox"]:checked').length;
      sec.querySelector("#lu-metamagic-count").textContent = String(count);
    });
    sec.appendChild(list);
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

  // Secrets magiques (Magical Secrets, Barde niveaux 10/14/18, docs/adr/
  // classes/bard.md chantier E) — catalogue COMPLET (toutes classes), pas
  // filtré sur la classe du joueur contrairement à "Nouveaux sorts" ci-dessus
  // (eligibleSpellsForLevelUp filtre sur classId, on le contourne ici).
  if (pending.magicalSecretsChoiceRequired) {
    const maxTier = Object.entries(me.resources || {})
      .filter(([key, r]) => key.startsWith("spellSlot") && r.max > 0)
      .reduce((max, [key]) => Math.max(max, parseInt(key.slice(9), 10)), 0);
    const eligible = Object.values(spellCatalog)
      .filter((s) => s.level >= 1 && s.level <= maxTier && !(me.knownSpells || []).includes(s.index))
      .sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));
    const sec = document.createElement("section");
    sec.className = "level-up-section";
    sec.innerHTML = `<h4>Secrets magiques (<span id="lu-magical-secrets-count">0</span> / 2)</h4>`;
    const list = document.createElement("div");
    list.id = "lu-magical-secrets-list";
    list.className = "level-up-checklist";
    for (const s of eligible) {
      const label = document.createElement("label");
      label.innerHTML = `<input type="checkbox" value="${s.index}"> ${s.name} (niv. ${s.level})`;
      list.appendChild(label);
    }
    list.addEventListener("change", () => {
      const count = list.querySelectorAll('input[type="checkbox"]:checked').length;
      sec.querySelector("#lu-magical-secrets-count").textContent = String(count);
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

  if (pending.expertiseChoiceRequired) {
    body.expertiseChoices = [...levelUpContent.querySelectorAll('#lu-expertise-list input[type="checkbox"]:checked')].map(
      (cb) => cb.value,
    );
  }

  if (pending.magicalSecretsChoiceRequired) {
    body.chosenMagicalSecrets = [
      ...levelUpContent.querySelectorAll('#lu-magical-secrets-list input[type="checkbox"]:checked'),
    ].map((cb) => cb.value);
  }

  if (pending.favoredEnemyChoiceRequired) {
    body.chosenFavoredEnemy = document.getElementById("lu-favored-enemy-select")?.value;
  }

  if (pending.metamagicChoiceRequired) {
    body.chosenMetamagic = [...levelUpContent.querySelectorAll('#lu-metamagic-list input[type="checkbox"]:checked')].map(
      (cb) => cb.value,
    );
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
    { cat: "currency", label: "Bourse", categories: ["currency"] },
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

  // La monnaie (systems/dnd5e/currency.js) n'a aucune action de menu contextuel
  // (pas d'équiper/donner/détruire pour l'instant, voir "V1 achat uniquement"
  // du chantier marchand) — clic désactivé pour éviter un menu vide.
  if (item.category !== "currency") {
    row.addEventListener("click", (e) => {
      hideItemTooltip();
      openItemContextMenu(e, inst, item);
    });
  }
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

// Logique client : SSE, dés, envoi d'actions.

// Récupère l'identifiant du joueur depuis l'URL (ex: /simil → "simil").
const PLAYER_ID = window.location.pathname.split("/").filter(Boolean)[0] || "";

// Stocke les données des joueurs reçues depuis le serveur (snapshot).
let allPlayers = {};

// --- DOM helpers -----------------------------------------------------------

const log = document.getElementById("log");
const lastRoll = document.getElementById("last-roll");
const objectiveEl = document.getElementById("objective");
const playersSection = document.getElementById("players-section");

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
      // Mettre à jour le titre et le label "tu es" avec les données du joueur.
      const me = event.players && event.players[PLAYER_ID];
      if (me) {
        document.title = `${me.emoji} ${me.name} — La Crypte du Comte Rigobert`;
        document.getElementById("who").textContent = `Tu es ${me.emoji} ${me.name}.`;
      }
      if (event.started) appendSystem("Partie déjà en cours.");
      else if (event.configured) appendSystem("En attente des autres joueurs…");
      else appendSystem("En attente de la configuration par l'administrateur…");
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

    case "game_over":
      appendSystem(event.message || "Fin de la partie.");
      document.getElementById("action-input").disabled = true;
      document.querySelector(".action button").disabled = true;
      break;

    case "reset":
      log.innerHTML = "";
      lastRoll.textContent = "";
      playersSection.innerHTML = "";
      allPlayers = {};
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
    submitBtn.disabled = false;
    input.focus();
  }
});

// --- Reset -----------------------------------------------------------------

document.getElementById("reset").addEventListener("click", async () => {
  if (!confirm("Réinitialiser la partie ?")) return;
  await fetch("/admin/reset", { method: "POST" });
});

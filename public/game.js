// Logique client : SSE, dés, envoi d'actions.

const PLAYER_ID = window.location.pathname.includes("nathan") ? "nathan" : "simil";
const PLAYER_LABEL = PLAYER_ID === "simil" ? "⚔️ Simil" : "🧙 Nathan";

document.title = `${PLAYER_LABEL} — La Crypte du Comte Rigobert`;
document.getElementById("who").textContent = `Tu es ${PLAYER_LABEL}.`;
document.getElementById(`card-${PLAYER_ID}`).classList.add("me");

// --- DOM helpers -----------------------------------------------------------

const log = document.getElementById("log");
const lastRoll = document.getElementById("last-roll");
const objectiveEl = document.getElementById("objective");

function appendEntry({ kind, speaker, text }) {
  const entry = document.createElement("div");
  entry.className = `entry ${kind}`;
  if (speaker) {
    const s = document.createElement("span");
    s.className = "speaker";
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
  const who = player === "simil" ? "⚔️ Simil" : "🧙 Nathan";
  div.textContent =
    player === PLAYER_ID
      ? `🎲 Le MJ te demande un jet de d20 — clique sur d20 !`
      : `🎲 Le MJ attend un jet de d20 de ${who}…`;
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
}

function updateHP(players) {
  for (const id of ["simil", "nathan"]) {
    const p = players[id];
    if (!p) continue;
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
    case "snapshot":
      objectiveEl.textContent = event.objective || "";
      if (event.players) updateHP(event.players);
      if (event.started) appendSystem("Partie déjà en cours.");
      else appendSystem("En attente de l'autre joueur…");
      break;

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

    case "player_action":
      appendEntry({
        kind: event.player,
        speaker: event.player === "simil" ? "⚔️ Simil" : "🧙 Nathan",
        text: event.text,
      });
      break;

    case "dice_roll": {
      const who = event.player === "simil" ? "⚔️ Simil" : "🧙 Nathan";
      const flair = event.die === "d20" && event.value === 20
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

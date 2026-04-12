// Logique de la page d'administration.

let classes = {}; // données des classes reçues depuis /api/classes

// --- Initialisation --------------------------------------------------------

async function init() {
  // Charger les classes disponibles et le statut actuel en parallèle.
  const [classesData, status] = await Promise.all([
    fetch("/api/classes").then((r) => r.json()),
    fetch("/admin/status").then((r) => r.json()),
  ]);

  classes = classesData;
  buildPlayerRows(parseInt(document.getElementById("player-count").value, 10));
  renderStatus(status);
}

// --- Statut ----------------------------------------------------------------

function renderStatus(status) {
  const badge = document.getElementById("status-badge");
  const statusPlayers = document.getElementById("status-players");

  if (!status.configured) {
    badge.className = "status-badge unconfigured";
    badge.textContent = "Non configurée";
    statusPlayers.textContent = "";
  } else if (status.finished) {
    badge.className = "status-badge finished";
    badge.textContent = "Terminée";
  } else if (status.started) {
    badge.className = "status-badge ongoing";
    badge.textContent = "En cours";
  } else {
    badge.className = "status-badge waiting";
    badge.textContent = "En attente des joueurs";
  }

  if (status.configured && Object.keys(status.players).length > 0) {
    statusPlayers.innerHTML = Object.values(status.players)
      .map(
        (p) =>
          `<span style="margin-right:12px;">${p.emoji} <strong style="color:${p.color}">${p.name}</strong> (${p.character})</span>`,
      )
      .join("");
  }
}

// --- Construction du formulaire --------------------------------------------

function buildPlayerRows(count) {
  const container = document.getElementById("player-inputs");
  const existing = Array.from(container.querySelectorAll(".player-row"));

  // Ajouter les lignes manquantes.
  while (container.querySelectorAll(".player-row").length < count) {
    const i = container.querySelectorAll(".player-row").length + 1;
    container.appendChild(createPlayerRow(i));
  }

  // Supprimer les lignes en trop.
  const rows = container.querySelectorAll(".player-row");
  for (let i = rows.length - 1; i >= count; i--) {
    rows[i].remove();
  }
}

function createPlayerRow(index) {
  const row = document.createElement("div");
  row.className = "player-row";

  const num = document.createElement("span");
  num.className = "player-index";
  num.textContent = `${index}.`;

  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.placeholder = `Nom du joueur ${index}`;
  nameInput.maxLength = 30;
  nameInput.required = true;

  const classSelect = document.createElement("select");
  for (const [id, cls] of Object.entries(classes)) {
    const opt = document.createElement("option");
    opt.value = id;
    opt.textContent = `${cls.emoji} ${cls.name}`;
    classSelect.appendChild(opt);
  }

  row.appendChild(num);
  row.appendChild(nameInput);
  row.appendChild(classSelect);
  return row;
}

// --- Soumission du formulaire ----------------------------------------------

document.getElementById("player-count").addEventListener("input", (e) => {
  const val = Math.min(6, Math.max(1, parseInt(e.target.value, 10) || 1));
  buildPlayerRows(val);
});

document.getElementById("setup-btn").addEventListener("click", async () => {
  const errorEl = document.getElementById("error-msg");
  errorEl.style.display = "none";

  const rows = document.querySelectorAll("#player-inputs .player-row");
  const players = [];

  for (const row of rows) {
    const name = row.querySelector("input[type=text]").value.trim();
    const classId = row.querySelector("select").value;
    if (!name) {
      showError("Tous les joueurs doivent avoir un nom.");
      return;
    }
    players.push({ name, classId });
  }

  const btn = document.getElementById("setup-btn");
  btn.disabled = true;
  btn.textContent = "Configuration…";

  try {
    const res = await fetch("/admin/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ players }),
    });
    const data = await res.json();

    if (!res.ok) {
      showError(data.error || "Erreur lors de la configuration.");
      return;
    }

    renderUrls(data.players);
    // Rafraîchir le statut.
    const status = await fetch("/admin/status").then((r) => r.json());
    renderStatus(status);
  } catch {
    showError("Impossible de contacter le serveur.");
  } finally {
    btn.disabled = false;
    btn.textContent = "Configurer la partie";
  }
});

function showError(msg) {
  const el = document.getElementById("error-msg");
  el.textContent = msg;
  el.style.display = "block";
}

// --- Affichage des liens joueurs -------------------------------------------

function renderUrls(players) {
  const section = document.getElementById("urls-section");
  const list = document.getElementById("url-list");
  list.innerHTML = "";

  for (const p of players) {
    const item = document.createElement("div");
    item.className = "player-url-item";

    const dot = document.createElement("span");
    dot.className = "player-url-dot";
    dot.style.background = p.color;

    const name = document.createElement("span");
    name.className = "player-url-name";
    name.style.color = p.color;
    name.textContent = `${p.emoji} ${p.name}`;

    const link = document.createElement("span");
    link.className = "player-url-link";
    link.textContent = p.url;

    const copyBtn = document.createElement("button");
    copyBtn.className = "copy-btn";
    copyBtn.textContent = "Copier";
    copyBtn.addEventListener("click", () => {
      navigator.clipboard.writeText(p.url).then(() => {
        copyBtn.textContent = "Copié ✓";
        copyBtn.classList.add("copied");
        setTimeout(() => {
          copyBtn.textContent = "Copier";
          copyBtn.classList.remove("copied");
        }, 2000);
      });
    });

    item.appendChild(dot);
    item.appendChild(name);
    item.appendChild(link);
    item.appendChild(copyBtn);
    list.appendChild(item);
  }

  section.style.display = "block";
  section.scrollIntoView({ behavior: "smooth" });
}

// --- Reset -----------------------------------------------------------------

document.getElementById("reset-btn").addEventListener("click", async () => {
  if (!confirm("Réinitialiser la partie ? Les joueurs conservent leurs personnages mais l'historique est effacé.")) return;
  await fetch("/admin/reset", { method: "POST" });
  const status = await fetch("/admin/status").then((r) => r.json());
  renderStatus(status);
});

// --- Lancement -------------------------------------------------------------

init();

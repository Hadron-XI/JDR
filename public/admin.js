// Logique de la page d'administration.

let classes = {};    // données des classes reçues depuis /api/classes
let scenarios = [];  // liste des scénarios reçue depuis /api/scenarios
let selectedScenarioId = null;

// --- Initialisation --------------------------------------------------------

async function init() {
  // Charger les classes, le statut, les sauvegardes et la config autosave en parallèle.
  const [classesData, scenariosData, status, saves, autosaveConfig] = await Promise.all([
    fetch("/api/classes").then((r) => r.json()),
    fetch("/api/scenarios").then((r) => r.json()),
    fetch("/admin/status").then((r) => r.json()),
    fetch("/admin/saves").then((r) => r.json()),
    fetch("/admin/autosave").then((r) => r.json()),
  ]);

  classes = classesData;
  scenarios = scenariosData;
  renderScenarios(scenarios);
  buildPlayerRows(parseInt(document.getElementById("player-count").value, 10));
  renderStatus(status);
  renderSaves(saves);
  renderAutosaveConfig(autosaveConfig);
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

// --- Sélecteur de scénario -------------------------------------------------

function renderScenarios(list) {
  const ul = document.getElementById("scenario-list");
  ul.innerHTML = "";
  for (const s of list) {
    const li = document.createElement("li");
    li.className = "scenario-item";
    li.textContent = s.title;
    li.dataset.id = s.id;
    li.addEventListener("click", () => selectScenario(s));
    ul.appendChild(li);
  }
  // Pré-sélectionner le premier scénario.
  if (list.length > 0) selectScenario(list[0]);
}

function selectScenario(s) {
  selectedScenarioId = s.id;

  // Mettre en évidence l'élément sélectionné.
  document.querySelectorAll(".scenario-item").forEach((el) => {
    el.classList.toggle("selected", el.dataset.id === s.id);
  });

  // Afficher le synopsis.
  const box = document.getElementById("scenario-synopsis");
  box.innerHTML = "";

  const badge = document.createElement("span");
  badge.className = "duration-badge";
  badge.textContent = s.duration;

  const text = document.createElement("span");
  text.className = "synopsis-text";
  text.textContent = s.synopsis;

  box.appendChild(badge);
  box.appendChild(text);
}

// --- Construction du formulaire --------------------------------------------

function buildPlayerRows(count) {
  const container = document.getElementById("player-inputs");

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

  if (!selectedScenarioId) {
    showError("Veuillez choisir un scénario.");
    return;
  }

  const btn = document.getElementById("setup-btn");
  btn.disabled = true;
  btn.textContent = "Configuration…";

  try {
    const res = await fetch("/admin/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenarioId: selectedScenarioId, players }),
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

// --- Sauvegardes -----------------------------------------------------------

function renderSaves(saves) {
  const list = document.getElementById("saves-list");
  const empty = document.getElementById("saves-empty");

  // Vider la liste (en conservant l'élément "vide").
  Array.from(list.children).forEach((el) => {
    if (el.id !== "saves-empty") el.remove();
  });

  if (!saves || saves.length === 0) {
    empty.style.display = "block";
    return;
  }
  empty.style.display = "none";

  for (const save of saves) {
    const row = document.createElement("div");
    row.className = "save-row";

    const badge = document.createElement("span");
    badge.className = "save-badge" + (save.is_autosave ? " auto" : "");
    badge.textContent = save.is_autosave ? "auto" : "manuel";

    const name = document.createElement("span");
    name.className = "save-name";
    name.textContent = save.name;

    const date = document.createElement("span");
    date.className = "save-date";
    date.textContent = formatDate(save.updated_at);

    const actions = document.createElement("div");
    actions.className = "save-actions";

    const loadBtn = document.createElement("button");
    loadBtn.className = "btn-small";
    loadBtn.textContent = "Charger";
    loadBtn.addEventListener("click", () => loadSave(save.id, save.name));

    const delBtn = document.createElement("button");
    delBtn.className = "btn-small danger";
    delBtn.textContent = "Supprimer";
    delBtn.addEventListener("click", () => deleteSave(save.id));

    actions.appendChild(loadBtn);
    actions.appendChild(delBtn);
    row.appendChild(badge);
    row.appendChild(name);
    row.appendChild(date);
    row.appendChild(actions);
    list.appendChild(row);
  }
}

async function refreshSaves() {
  const saves = await fetch("/admin/saves").then((r) => r.json());
  renderSaves(saves);
}

document.getElementById("save-btn").addEventListener("click", async () => {
  const input = document.getElementById("save-name");
  const name = input.value.trim();
  if (!name) {
    input.focus();
    return;
  }

  const btn = document.getElementById("save-btn");
  btn.disabled = true;
  btn.textContent = "Sauvegarde…";

  try {
    const res = await fetch("/admin/saves", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    const data = await res.json();
    if (!res.ok) {
      alert(data.error || "Erreur lors de la sauvegarde.");
      return;
    }
    input.value = "";
    await refreshSaves();
  } catch {
    alert("Impossible de contacter le serveur.");
  } finally {
    btn.disabled = false;
    btn.textContent = "Sauvegarder";
  }
});

async function loadSave(id, name) {
  if (!confirm(`Charger la sauvegarde "${name}" ? La partie en cours sera remplacée.`)) return;
  const res = await fetch(`/admin/saves/${id}/load`, { method: "POST" });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    alert(data.error || "Erreur lors du chargement.");
    return;
  }
  const status = await fetch("/admin/status").then((r) => r.json());
  renderStatus(status);
}

async function deleteSave(id) {
  if (!confirm("Supprimer cette sauvegarde ?")) return;
  await fetch(`/admin/saves/${id}`, { method: "DELETE" });
  await refreshSaves();
}

function formatDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleDateString("fr-FR", {
    day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  });
}

// --- Sauvegarde automatique ------------------------------------------------

function renderAutosaveConfig(config) {
  document.getElementById("autosave-toggle").checked = !!config.enabled;
  document.getElementById("autosave-interval").value = config.intervalMinutes || 5;
  updateAutosaveStatus(config);
}

function updateAutosaveStatus(config) {
  const el = document.getElementById("autosave-status");
  el.textContent = config.enabled
    ? `Sauvegarde automatique active — toutes les ${config.intervalMinutes} minute(s).`
    : "Sauvegarde automatique désactivée.";
}

document.getElementById("autosave-apply").addEventListener("click", async () => {
  const enabled = document.getElementById("autosave-toggle").checked;
  const intervalMinutes = parseInt(document.getElementById("autosave-interval").value, 10) || 5;

  const res = await fetch("/admin/autosave", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled, intervalMinutes }),
  });
  const data = await res.json();
  if (res.ok) updateAutosaveStatus(data);
});

// Appliquer immédiatement quand on bascule le switch.
document.getElementById("autosave-toggle").addEventListener("change", () => {
  document.getElementById("autosave-apply").click();
});

// --- Lancement -------------------------------------------------------------

init();

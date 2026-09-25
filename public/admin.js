// Logique de la page d'administration.

let classes = {};    // données des classes reçues depuis /api/classes
let scenarios = [];  // liste des scénarios reçue depuis /api/scenarios
let selectedScenarioId = null;

// --- Initialisation --------------------------------------------------------

async function init() {
  // Charger les classes, le statut, les sauvegardes et la config autosave en parallèle.
  const [classesData, scenariosData, status, saves, autosaveConfig, systemsData, campaignsData, mjProvidersData, mjProviderSetting, devModeSetting] = await Promise.all([
    fetch("/api/classes").then((r) => r.json()),
    fetch("/api/scenarios").then((r) => r.json()),
    fetch("/admin/status").then((r) => r.json()),
    fetch("/admin/saves").then((r) => r.json()),
    fetch("/admin/autosave").then((r) => r.json()),
    fetch("/api/systems").then((r) => r.json()),
    fetch("/api/campaigns").then((r) => r.json()),
    fetch("/api/mj-providers").then((r) => r.json()),
    fetch("/admin/mj-provider").then((r) => r.json()),
    fetch("/admin/dev-mode").then((r) => r.json()),
  ]);

  classes = classesData;
  scenarios = scenariosData;
  renderScenarios(scenarios);
  buildPlayerRows(parseInt(document.getElementById("player-count").value, 10));
  renderStatus(status);
  renderSaves(saves);
  renderAutosaveConfig(autosaveConfig);

  renderSystemSelect(systemsData);
  renderCampaignList(campaignsData.available || []);
  renderResumeList(campaignsData.inProgress || []);
  renderMjProviderSelect(mjProvidersData, mjProviderSetting.id);
  document.getElementById("dev-mode-toggle").checked = devModeSetting.enabled;
}

// Case à cocher "Mode développeur" — lue au moment de la soumission des 3
// formulaires qui démarrent/reprennent une partie (setup léger, nouvelle
// campagne, reprise de campagne), même principe que selectedMjProviderId().
function selectedDevMode() {
  return document.getElementById("dev-mode-toggle").checked;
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
      .map((p) => `<span style="margin-right:12px;">${statusPlayerLabel(p)}</span>`)
      .join("");
  }
}

// Libellé d'un joueur pour le statut admin — léger (emoji + nom de classe) ou
// dnd5e (classe/niveau, ni emoji ni nom de classe humain disponible ici).
function statusPlayerLabel(p) {
  const emojiPart = p.emoji ? `${p.emoji} ` : "";
  const classPart = p.character || (p.classId ? `${p.classId.charAt(0).toUpperCase()}${p.classId.slice(1)} niv. ${p.level ?? 1}` : "");
  return `${emojiPart}<strong style="color:${p.color}">${p.name}</strong>${classPart ? ` (${classPart})` : ""}`;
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
      body: JSON.stringify({ scenarioId: selectedScenarioId, players, mjProviderId: selectedMjProviderId(), devMode: selectedDevMode() }),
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
    name.textContent = p.emoji ? `${p.emoji} ${p.name}` : p.name;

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

async function refreshCampaigns() {
  const data = await fetch("/api/campaigns").then((r) => r.json());
  renderCampaignList(data.available || []);
  renderResumeList(data.inProgress || []);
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

// --- Sélecteur de système ----------------------------------------------------

function renderSystemSelect(list) {
  const select = document.getElementById("system-select");
  select.innerHTML = "";
  for (const s of list) {
    const opt = document.createElement("option");
    opt.value = s.id;
    opt.textContent = s.label;
    select.appendChild(opt);
  }
}

document.getElementById("system-select").addEventListener("change", (e) => {
  const isDnd5e = e.target.value === "dnd5e";
  document.getElementById("leger-setup").hidden = isDnd5e;
  document.getElementById("dnd5e-setup").hidden = !isDnd5e;
});

// --- Sélecteur de fournisseur MJ (Claude ou Ollama local) -------------------
// Partagé entre les deux formulaires (léger/dnd5e), voir admin.html — la
// valeur choisie est envoyée dans les 3 routes qui démarrent/reprennent une
// partie (POST /admin/setup, /admin/campaigns, /admin/campaigns/:id/resume).

function renderMjProviderSelect(list, currentId) {
  const select = document.getElementById("mj-provider-select");
  select.innerHTML = "";
  for (const p of list) {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = p.label;
    select.appendChild(opt);
  }
  select.value = currentId || "anthropic";
  updateMjProviderTestButton();
}

function selectedMjProviderId() {
  return document.getElementById("mj-provider-select").value;
}

function updateMjProviderTestButton() {
  document.getElementById("mj-provider-test-btn").hidden = selectedMjProviderId() !== "ollama";
  document.getElementById("mj-provider-test-result").textContent = "";
}

document.getElementById("mj-provider-select").addEventListener("change", updateMjProviderTestButton);

document.getElementById("mj-provider-test-btn").addEventListener("click", async () => {
  const resultEl = document.getElementById("mj-provider-test-result");
  resultEl.textContent = "Test en cours…";
  try {
    const res = await fetch(`/api/mj-provider-health?id=${encodeURIComponent(selectedMjProviderId())}`);
    const data = await res.json();
    resultEl.textContent = data.ok
      ? `✅ Ollama joignable${data.modelAvailable === false ? ` (modèle "${data.model}" non trouvé sur le serveur)` : ""}`
      : `❌ Ollama injoignable (${data.error || "erreur inconnue"})`;
  } catch {
    resultEl.textContent = "❌ Impossible de contacter le serveur de jeu.";
  }
});

// --- Campagnes dnd5e : onglets ----------------------------------------------

document.getElementById("campaign-tab-new").addEventListener("click", () => switchCampaignTab("new"));
document.getElementById("campaign-tab-resume").addEventListener("click", () => switchCampaignTab("resume"));

function switchCampaignTab(which) {
  document.getElementById("campaign-tab-new").classList.toggle("active", which === "new");
  document.getElementById("campaign-tab-resume").classList.toggle("active", which === "resume");
  document.getElementById("campaign-new").hidden = which !== "new";
  document.getElementById("campaign-resume").hidden = which !== "resume";
}

// --- Campagnes dnd5e : nouvelle campagne ------------------------------------

let selectedCampaign = null;
// Slugs des personnages déjà importés et enregistrés côté serveur pour la
// campagne en cours de préparation (voir POST /admin/campaigns/:id/characters/import).
let importedPlayerSlugs = [];

function renderCampaignList(list) {
  const ul = document.getElementById("campaign-list");
  ul.innerHTML = "";
  for (const c of list) {
    const li = document.createElement("li");
    li.className = "scenario-item";
    li.textContent = c.title;
    li.dataset.id = c.id;
    li.addEventListener("click", () => selectCampaign(c));
    ul.appendChild(li);
  }
  if (list.length > 0) {
    selectCampaign(list[0]);
  } else {
    selectedCampaign = null;
    document.getElementById("campaign-synopsis").innerHTML =
      '<span class="synopsis-placeholder">Aucune campagne disponible — écrivez un fichier campaigns/&lt;id&gt;.js pour en ajouter une (voir README.md, rubrique "Outils d\'auteur").</span>';
    document.getElementById("campaign-roster").innerHTML = "";
  }
}

function selectCampaign(c) {
  selectedCampaign = c;
  document.querySelectorAll("#campaign-list .scenario-item").forEach((el) => {
    el.classList.toggle("selected", el.dataset.id === c.id);
  });

  const box = document.getElementById("campaign-synopsis");
  box.innerHTML = "";
  const text = document.createElement("span");
  text.className = "synopsis-text";
  text.textContent = c.synopsis || "(pas de synopsis)";
  box.appendChild(text);

  renderCampaignRoster(c);
}

function renderCampaignRoster(campaign) {
  importedPlayerSlugs = [];
  const container = document.getElementById("campaign-roster");
  container.innerHTML = "";

  // Personnages déjà enregistrés pour cette campagne (import/création faits
  // lors d'une visite précédente de cette page, avant même de cliquer
  // "Démarrer la campagne" — voir GET /api/campaigns#available côté serveur,
  // qui expose existingCharacters tant que la campagne n'a jamais été
  // réellement chargée en jeu). Sert à la fois à précocher les pregens déjà
  // ajoutés et à retrouver les personnages importés/créés dans la liste
  // ci-dessous, sans quoi ils semblent avoir disparu en revenant sur cette page.
  const existingByName = new Map((campaign.existingCharacters || []).map((ch) => [ch.name, ch]));

  const pregenTitle = document.createElement("p");
  pregenTitle.className = "roster-meta";
  pregenTitle.textContent = "Personnages préconstruits :";
  container.appendChild(pregenTitle);

  for (const pg of campaign.pregens || []) {
    const row = document.createElement("label");
    row.className = "roster-row";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = pg.id;
    checkbox.className = "pregen-checkbox";
    checkbox.checked = existingByName.has(pg.name);

    const name = document.createElement("span");
    name.className = "roster-name";
    name.textContent = pg.name;

    const meta = document.createElement("span");
    meta.className = "roster-meta";
    meta.textContent = `${pg.class} niveau ${pg.level}`;

    row.appendChild(checkbox);
    row.appendChild(name);
    row.appendChild(meta);
    container.appendChild(row);
  }

  // Personnages importés/créés lors d'une visite précédente (source
  // "import"/"created", par opposition aux pregens ci-dessus) — affichés
  // comme déjà présents, et comptés dans importedPlayerSlugs pour que le
  // bouton "Démarrer la campagne" les reconnaisse sans avoir à les
  // ré-importer/recréer.
  for (const ch of campaign.existingCharacters || []) {
    if (ch.source === "pregen") continue;
    importedPlayerSlugs.push(ch.playerSlug);
    const row = document.createElement("label");
    row.className = "roster-row";
    const name = document.createElement("span");
    name.className = "roster-name";
    name.textContent = ch.name;
    const meta = document.createElement("span");
    meta.className = "roster-meta";
    meta.textContent = `${ch.class} niveau ${ch.level} — déjà ${ch.source === "created" ? "créé" : "importé"}`;
    row.appendChild(name);
    row.appendChild(meta);
    container.appendChild(row);
  }

  const importSection = document.createElement("div");
  importSection.className = "import-row";

  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = ".json";

  const importBtn = document.createElement("button");
  importBtn.type = "button";
  importBtn.className = "btn-small";
  importBtn.textContent = "Importer un personnage";
  importBtn.addEventListener("click", () => importCharacterFile(campaign.id, fileInput));

  const createBtn = document.createElement("button");
  createBtn.type = "button";
  createBtn.className = "btn-small";
  createBtn.textContent = "Créer un personnage";
  createBtn.addEventListener("click", () => {
    window.location.href = `/character-creator.html?campaignId=${encodeURIComponent(campaign.id)}`;
  });

  importSection.appendChild(fileInput);
  importSection.appendChild(importBtn);
  importSection.appendChild(createBtn);
  container.appendChild(importSection);

  const importedList = document.createElement("div");
  importedList.id = "imported-list";
  container.appendChild(importedList);
}

async function importCharacterFile(campaignId, fileInput) {
  const file = fileInput.files[0];
  if (!file) return;

  let character;
  try {
    character = JSON.parse(await file.text());
  } catch {
    renderImportResult({ name: file.name, valid: false, errors: ["Le fichier n'est pas un JSON valide."] });
    return;
  }

  try {
    const res = await fetch(`/admin/campaigns/${campaignId}/characters/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ character }),
    });
    const data = await res.json();
    if (!res.ok) {
      renderImportResult({ name: character.name || file.name, valid: false, errors: data.errors || [data.error] });
      return;
    }
    importedPlayerSlugs.push(data.playerSlug);
    renderImportResult({ name: character.name, valid: true, errors: [] });
    fileInput.value = "";
  } catch {
    renderImportResult({ name: character.name || file.name, valid: false, errors: ["Impossible de contacter le serveur."] });
  }
}

function renderImportResult({ name, valid, errors }) {
  const list = document.getElementById("imported-list");

  const row = document.createElement("div");
  row.className = "imported-character " + (valid ? "valid" : "invalid");
  row.textContent = valid ? `✓ ${name} importé.` : `✗ ${name || "Personnage"} — invalide.`;
  list.appendChild(row);

  if (!valid && errors && errors.length) {
    const ul = document.createElement("ul");
    ul.className = "import-errors";
    for (const e of errors) {
      const li = document.createElement("li");
      li.textContent = e;
      ul.appendChild(li);
    }
    list.appendChild(ul);
  }
}

function showCampaignError(msg) {
  const el = document.getElementById("campaign-error-msg");
  el.textContent = msg;
  el.style.display = "block";
}

document.getElementById("campaign-start-btn").addEventListener("click", async () => {
  const errorEl = document.getElementById("campaign-error-msg");
  errorEl.style.display = "none";

  if (!selectedCampaign) {
    showCampaignError("Veuillez choisir une campagne.");
    return;
  }
  const pregenIds = Array.from(document.querySelectorAll(".pregen-checkbox:checked")).map((el) => el.value);
  if (pregenIds.length === 0 && importedPlayerSlugs.length === 0) {
    showCampaignError("Choisissez au moins un personnage (préconstruit ou importé).");
    return;
  }

  const btn = document.getElementById("campaign-start-btn");
  btn.disabled = true;
  btn.textContent = "Démarrage…";

  try {
    const res = await fetch("/admin/campaigns", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ campaignId: selectedCampaign.id, pregenIds, mjProviderId: selectedMjProviderId(), devMode: selectedDevMode() }),
    });
    const data = await res.json();
    if (!res.ok) {
      showCampaignError(data.error || "Erreur lors du démarrage.");
      return;
    }
    renderUrls(data.players);
    const status = await fetch("/admin/status").then((r) => r.json());
    renderStatus(status);
  } catch {
    showCampaignError("Impossible de contacter le serveur.");
  } finally {
    btn.disabled = false;
    btn.textContent = "Démarrer la campagne";
  }
});

// --- Campagnes dnd5e : reprise -----------------------------------------------

function renderResumeList(list) {
  const container = document.getElementById("campaign-resume-list");
  const empty = document.getElementById("campaign-resume-empty");
  container.innerHTML = "";

  if (!list || list.length === 0) {
    empty.style.display = "block";
    return;
  }
  empty.style.display = "none";

  for (const c of list) {
    const row = document.createElement("div");
    row.className = "resume-row";

    const name = document.createElement("span");
    name.className = "resume-name";
    name.textContent = c.name;

    const meta = document.createElement("span");
    meta.className = "resume-meta";
    meta.textContent = `${c.characters.length} personnage(s) — ${c.status}`;

    const btn = document.createElement("button");
    btn.className = "btn-small";
    btn.textContent = "Reprendre";
    btn.addEventListener("click", () => resumeCampaign(c.id, c.name));

    const delBtn = document.createElement("button");
    delBtn.className = "btn-small danger";
    delBtn.textContent = "Supprimer";
    delBtn.addEventListener("click", () => deleteCampaign(c.id, c.name));

    row.appendChild(name);
    row.appendChild(meta);
    row.appendChild(btn);
    row.appendChild(delBtn);
    container.appendChild(row);
  }
}

async function resumeCampaign(id, name) {
  if (!confirm(`Reprendre la campagne "${name}" ? La partie en cours sera remplacée.`)) return;
  const res = await fetch(`/admin/campaigns/${id}/resume`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mjProviderId: selectedMjProviderId(), devMode: selectedDevMode() }),
  });
  const data = await res.json();
  if (!res.ok) {
    alert(data.error || "Erreur lors de la reprise.");
    return;
  }
  renderUrls(data.players);
  const status = await fetch("/admin/status").then((r) => r.json());
  renderStatus(status);
}

async function deleteCampaign(id, name) {
  if (!confirm(`Supprimer la campagne "${name}" ? Les personnages et la progression seront définitivement perdus.`)) return;
  const res = await fetch(`/admin/campaigns/${id}`, { method: "DELETE" });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    alert(data.error || "Erreur lors de la suppression.");
    return;
  }
  await refreshCampaigns();
  const status = await fetch("/admin/status").then((r) => r.json());
  renderStatus(status);
  if (!status.configured) {
    document.getElementById("urls-section").style.display = "none";
  }
}

// --- Lancement -------------------------------------------------------------

init();

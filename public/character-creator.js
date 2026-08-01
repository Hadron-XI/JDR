// Éditeur de création de personnage dnd5e (phase 3). La validation qui fait
// foi reste serveur (POST /admin/campaigns/:id/characters/create, phase 4) —
// tout ce qui est calculé ici (points restants, budget d'équipement) est un
// doublon d'affichage en lecture seule, voir character-builder.js côté serveur.

const params = new URLSearchParams(location.search);
const CAMPAIGN_ID = params.get("campaignId");

const ABILITY_KEYS = ["str", "dex", "con", "int", "wis", "cha"];
const ABILITY_LABELS = {
  str: "Force", dex: "Dextérité", con: "Constitution",
  int: "Intelligence", wis: "Sagesse", cha: "Charisme",
};
const STANDARD_ARRAY = [15, 14, 13, 12, 10, 8];
// Doublon d'affichage de systems/dnd5e/character-builder.js#POINT_BUY_COST —
// la validation qui fait foi reste serveur (phase 4).
const POINT_BUY_COST = { 8: 0, 9: 1, 10: 2, 11: 3, 12: 4, 13: 5, 14: 7, 15: 9 };
const POINT_BUY_BUDGET = 27;

// Libellés français des 18 compétences SRD, même table que public/game.js#DND5E_SKILLS.
const SKILL_LABELS = {
  athletics: "Athlétisme", acrobatics: "Acrobaties", "sleight-of-hand": "Escamotage",
  stealth: "Discrétion", arcana: "Arcanes", history: "Histoire", investigation: "Investigation",
  nature: "Nature", religion: "Religion", "animal-handling": "Dressage", insight: "Intuition",
  medicine: "Médecine", perception: "Perception", survival: "Survie", deception: "Tromperie",
  intimidation: "Intimidation", performance: "Représentation", persuasion: "Persuasion",
};

// Ennemi juré (Rôdeur, docs/adr/classes/ranger.md) — doublon client des 14
// types de systems/dnd5e/favored-enemy.js#FAVORED_ENEMY_TYPES (liste stable,
// pas de catalogue serveur dédié à exposer pour un simple libellé).
const FAVORED_ENEMY_LABELS = {
  aberration: "Aberration", beast: "Bête", celestial: "Céleste", construct: "Artificiel",
  dragon: "Dragon", elemental: "Élémentaire", fey: "Fée", fiend: "Fiélon", giant: "Géant",
  humanoid: "Humanoïde", monstrosity: "Monstruosité", ooze: "Vase", plant: "Plante", undead: "Mort-vivant",
};

// Regroupement de l'équipement de départ par catégories (voir
// equipmentCategory.index sur chaque entrée d'equipment.json) — libellés
// français uniquement, le regroupement lui-même réutilise directement les
// champs déjà présents dans les données, aucune nouvelle donnée nécessaire.
const EQUIPMENT_CATEGORY_LABELS = {
  weapon: "Armes",
  armor: "Armures",
  "adventuring-gear": "Équipement d'aventurier",
  tools: "Outils",
  "mounts-and-vehicles": "Montures et véhicules",
};

// Sous-catégories : le nom du champ varie selon la catégorie principale
// (weaponCategory/armorCategory/gearCategory/toolCategory/vehicleCategory,
// voir equipmentSubcategoryName ci-dessous) mais les valeurs elles-mêmes ne
// se recoupent jamais entre catégories, une table à plat suffit.
const EQUIPMENT_SUBCATEGORY_LABELS = {
  Simple: "Armes simples",
  Martial: "Armes de guerre",
  Light: "Légère",
  Medium: "Intermédiaire",
  Heavy: "Lourde",
  Shield: "Bouclier",
  "Standard Gear": "Équipement courant",
  Ammunition: "Munitions",
  "Holy Symbols": "Symboles sacrés",
  "Arcane Foci": "Foyers arcaniques",
  "Druidic Foci": "Foyers druidiques",
  Kits: "Kits",
  "Equipment Packs": "Paquetages",
  "Artisan's Tools": "Outils d'artisan",
  "Gaming Sets": "Jeux",
  "Musical Instrument": "Instruments de musique",
  "Other Tools": "Autres outils",
  "Mounts and Other Animals": "Montures et animaux",
  "Tack, Harness, and Drawn Vehicles": "Harnachement et véhicules tractés",
  "Waterborne Vehicles": "Véhicules nautiques",
};

// Le champ de sous-catégorie n'a pas le même nom (ni la même forme : chaîne
// brute ou {index, name}) selon equipmentCategory — normalisé ici en un
// simple nom anglais, traduit ensuite via EQUIPMENT_SUBCATEGORY_LABELS.
function equipmentSubcategoryName(item) {
  const raw = item.weaponCategory ?? item.armorCategory ?? item.gearCategory ?? item.toolCategory ?? item.vehicleCategory;
  if (!raw) return "Autre";
  return typeof raw === "object" ? raw.name : raw;
}

let classesData = {};
let backgroundsData = {};
let spellsData = {};
let equipmentData = {};

let chosenSkillIds = []; // compétences choisies via le(s) choose-N de la classe
let chosenExpertiseIds = []; // Expertise (Voleur uniquement à la création)
let selectedSpellIds = new Set();
let selectedEquipmentIds = new Set();
let portraitFile = null;

const els = {};

init();

async function init() {
  if (!CAMPAIGN_ID) {
    showFatalError("Aucune campagne spécifiée (paramètre campaignId manquant dans l'URL).");
    return;
  }

  cacheElements();

  try {
    // ?system=dnd5e : ces catalogues doivent être servis même si aucune
    // partie dnd5e n'est actuellement chargée en mémoire côté serveur (cas
    // normal en préparation de campagne, avant tout démarrage/reprise) — voir
    // server.js#wantsDnd5e.
    [classesData, backgroundsData, spellsData, equipmentData] = await Promise.all([
      fetch("/api/classes?system=dnd5e").then((r) => r.json()),
      fetch("/api/backgrounds?system=dnd5e").then((r) => r.json()),
      fetch("/api/spells?system=dnd5e").then((r) => r.json()),
      fetch("/api/equipment?system=dnd5e").then((r) => r.json()),
    ]);
  } catch {
    showFatalError("Impossible de contacter le serveur pour charger les données de personnage.");
    return;
  }

  if (Object.keys(classesData).length === 0) {
    showFatalError("Aucune classe disponible — une partie dnd5e doit être active (configurez ou reprenez une campagne dnd5e depuis l'administration).");
    return;
  }

  populateClassSelect();
  populateBackgroundSelect();
  renderAbilityStandard();
  renderAbilityPointBuy();
  updateAbilityMethodVisibility();

  els.classSelect.addEventListener("change", onClassChange);
  els.backgroundSelect.addEventListener("change", onBackgroundChange);
  els.favoredEnemySelect.addEventListener("change", updateSubmitState);
  document.querySelectorAll('input[name="ability-method"]').forEach((r) => {
    r.addEventListener("change", () => {
      updateAbilityMethodVisibility();
      updateSubmitState();
    });
  });
  els.portraitInput.addEventListener("change", onPortraitChange);
  els.nameInput.addEventListener("input", updateSubmitState);
  els.form.addEventListener("submit", onSubmit);

  onClassChange();
  onBackgroundChange();
  updateSubmitState();
}

function cacheElements() {
  els.fatalError = document.getElementById("cc-fatal-error");
  els.form = document.getElementById("cc-form");
  els.nameInput = document.getElementById("name-input");
  els.portraitInput = document.getElementById("portrait-input");
  els.portraitPreview = document.getElementById("portrait-preview");
  els.classSelect = document.getElementById("class-select");
  els.classSkillChoice = document.getElementById("class-skill-choice");
  els.backgroundSelect = document.getElementById("background-select");
  els.backgroundInfo = document.getElementById("background-info");
  els.expertiseSection = document.getElementById("expertise-section");
  els.expertiseRemaining = document.getElementById("expertise-remaining");
  els.expertiseList = document.getElementById("expertise-list");
  els.favoredEnemySection = document.getElementById("favored-enemy-section");
  els.favoredEnemySelect = document.getElementById("favored-enemy-select");
  els.abilityStandard = document.getElementById("ability-standard");
  els.abilityPointBuy = document.getElementById("ability-pointbuy");
  els.abilityBudgetLine = document.getElementById("ability-budget-line");
  els.spellSection = document.getElementById("spell-section");
  els.spellRemaining = document.getElementById("spell-remaining");
  els.spellList = document.getElementById("spell-list");
  els.equipmentBudgetLine = document.getElementById("equipment-budget-line");
  els.equipmentList = document.getElementById("equipment-list");
  els.submitBtn = document.getElementById("cc-submit-btn");
  els.submitErrors = document.getElementById("cc-submit-errors");
  els.success = document.getElementById("cc-success");
}

function showFatalError(message) {
  els.fatalError.textContent = "⚠️ " + message;
  els.fatalError.style.display = "block";
  const form = document.getElementById("cc-form");
  if (form) form.style.display = "none";
}

// --- Classe ------------------------------------------------------------

function populateClassSelect() {
  els.classSelect.innerHTML = "";
  for (const [id, cls] of Object.entries(classesData)) {
    const opt = document.createElement("option");
    opt.value = id;
    opt.textContent = cls.name;
    els.classSelect.appendChild(opt);
  }
}

// N'isole que les blocs de choix de COMPÉTENCES parmi proficiencyChoices —
// les classes ont aussi des blocs de choix d'outils/instruments (ex. Barde,
// Moine), hors périmètre du moteur de jets de compétence (phase 5), ignorés
// ici. Un bloc de compétences a toutes ses options préfixées "skill-".
function skillChoiceBlocks(cls) {
  return (cls.proficiencyChoices || []).filter(
    (ch) => ch.from?.options?.length > 0 && ch.from.options.every((o) => o.item?.index?.startsWith("skill-")),
  );
}

function currentClass() {
  return classesData[els.classSelect.value];
}

function onClassChange() {
  chosenSkillIds = [];
  renderClassSkillChoice();
  renderExpertiseChoice();
  renderFavoredEnemyChoice();
  renderSpellSection();
  renderEquipmentList();
  updateSubmitState();
}

// --- Ennemi juré (Rôdeur uniquement à la création, docs/adr/classes/ranger.md) --
function renderFavoredEnemyChoice() {
  const isRanger = els.classSelect.value === "ranger";
  els.favoredEnemySection.hidden = !isRanger;
  if (!isRanger) return;
  const previousValue = els.favoredEnemySelect.value;
  els.favoredEnemySelect.innerHTML = "";
  for (const [id, label] of Object.entries(FAVORED_ENEMY_LABELS)) {
    const opt = document.createElement("option");
    opt.value = id;
    opt.textContent = label;
    els.favoredEnemySelect.appendChild(opt);
  }
  if ([...els.favoredEnemySelect.options].some((o) => o.value === previousValue)) {
    els.favoredEnemySelect.value = previousValue;
  }
}

function renderClassSkillChoice() {
  els.classSkillChoice.innerHTML = "";
  const cls = currentClass();
  if (!cls) return;

  for (const block of skillChoiceBlocks(cls)) {
    const wrap = document.createElement("div");
    wrap.style.marginTop = "10px";

    const hint = document.createElement("p");
    hint.className = "cc-hint";
    hint.textContent = `Choisissez ${block.choose} compétence(s) :`;
    wrap.appendChild(hint);

    const list = document.createElement("ul");
    list.className = "cc-choice-list";

    const skillIds = block.from.options.map((o) => o.item.index.replace(/^skill-/, ""));
    for (const skillId of skillIds) {
      const li = document.createElement("li");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.value = skillId;
      checkbox.addEventListener("change", () => onSkillChoiceChange(block.choose, list));

      const label = document.createElement("span");
      label.textContent = SKILL_LABELS[skillId] || skillId;

      li.appendChild(checkbox);
      li.appendChild(label);
      list.appendChild(li);
    }
    wrap.appendChild(list);
    els.classSkillChoice.appendChild(wrap);
  }
}

function onSkillChoiceChange(maxChoose, listEl) {
  const checkboxes = [...listEl.querySelectorAll('input[type="checkbox"]')];
  const checked = checkboxes.filter((c) => c.checked);
  for (const c of checkboxes) {
    c.disabled = !c.checked && checked.length >= maxChoose;
  }
  chosenSkillIds = [...document.querySelectorAll("#class-skill-choice input:checked")].map((c) => c.value);
  renderExpertiseChoice();
  updateSubmitState();
}

// --- Expertise (Voleur uniquement à la création — Barde niveaux 3/10 sont --
// des choix de montée de niveau, hors périmètre de cet éditeur) -----------

// Doublon client de systems/dnd5e/expertise.js#expertiseSlotsGrantedAtLevel
// pour le seul cas utile ici (niveau 1) — le Barde n'a jamais Expertise à la
// création, pas besoin de la table complète côté client.
const EXPERTISE_SLOTS_AT_CREATION = { rogue: 2 };

function expertiseSlotsAtCreation() {
  return EXPERTISE_SLOTS_AT_CREATION[els.classSelect.value] || 0;
}

// Compétences déjà maîtrisées (background + choix de classe) — même union
// que skillProficiencies côté serveur (server.js, POST .../characters/create).
function masteredSkillIds() {
  const bg = currentBackground();
  return [...new Set([...(bg?.skillProficiencies || []), ...chosenSkillIds])];
}

function renderExpertiseChoice() {
  const maxChoose = expertiseSlotsAtCreation();
  els.expertiseSection.hidden = maxChoose === 0;
  if (maxChoose === 0) {
    chosenExpertiseIds = [];
    updateSubmitState();
    return;
  }
  const mastered = masteredSkillIds();
  // Une compétence choisie précédemment peut ne plus être maîtrisée si le
  // joueur a changé d'historique ou de choix de compétences de classe entre-temps.
  chosenExpertiseIds = chosenExpertiseIds.filter((id) => mastered.includes(id));

  els.expertiseList.innerHTML = "";
  for (const skillId of mastered) {
    const li = document.createElement("li");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = skillId;
    checkbox.checked = chosenExpertiseIds.includes(skillId);
    checkbox.addEventListener("change", () => onExpertiseChoiceChange(maxChoose));
    const label = document.createElement("span");
    label.textContent = SKILL_LABELS[skillId] || skillId;
    li.appendChild(checkbox);
    li.appendChild(label);
    els.expertiseList.appendChild(li);
  }
  onExpertiseChoiceChange(maxChoose); // applique l'état disabled/le compteur initial
}

function onExpertiseChoiceChange(maxChoose) {
  const checkboxes = [...els.expertiseList.querySelectorAll('input[type="checkbox"]')];
  const checked = checkboxes.filter((c) => c.checked);
  for (const c of checkboxes) {
    c.disabled = !c.checked && checked.length >= maxChoose;
  }
  chosenExpertiseIds = checked.map((c) => c.value);
  els.expertiseRemaining.textContent = `Choisissez ${maxChoose} compétence(s) déjà maîtrisée(s) (${chosenExpertiseIds.length}/${maxChoose}) :`;
  updateSubmitState();
}

// --- Background ----------------------------------------------------------

function populateBackgroundSelect() {
  els.backgroundSelect.innerHTML = "";
  for (const [id, bg] of Object.entries(backgroundsData)) {
    const opt = document.createElement("option");
    opt.value = id;
    opt.textContent = bg.name;
    els.backgroundSelect.appendChild(opt);
  }
}

function currentBackground() {
  return backgroundsData[els.backgroundSelect.value];
}

function onBackgroundChange() {
  const bg = currentBackground();
  if (!bg) {
    els.backgroundInfo.innerHTML = "";
    renderExpertiseChoice();
    return;
  }
  const skillNames = (bg.skillProficiencies || []).map((id) => SKILL_LABELS[id] || id).join(", ");
  const toolNames = (bg.toolProficiencies || []).join(", ") || "aucun";
  els.backgroundInfo.innerHTML = `
    <p>Compétences : ${skillNames || "aucune"}</p>
    <p>Outils : ${toolNames}</p>
    <p>Langues au choix : ${bg.languages || 0}</p>
    <p><span class="cc-feature-name">${bg.feature?.name || ""}</span> — ${bg.feature?.desc || ""}</p>
  `;
  renderExpertiseChoice();
}

// --- Portrait --------------------------------------------------------------

function onPortraitChange() {
  portraitFile = els.portraitInput.files[0] || null;
  if (!portraitFile) {
    els.portraitPreview.style.display = "none";
    return;
  }
  els.portraitPreview.src = URL.createObjectURL(portraitFile);
  els.portraitPreview.style.display = "block";
}

// --- Caractéristiques ------------------------------------------------------

// Assignation courante { str: 15, dex: 14, ... } — une valeur du tableau
// standard par caractéristique, jamais dupliquée. Toujours tenue à jour en
// parallèle des <select> (voir onStandardSelectChange), pour savoir avec
// quelle caractéristique échanger quand l'utilisateur choisit une valeur déjà
// utilisée ailleurs.
let standardAssignment = {};

function renderAbilityStandard() {
  els.abilityStandard.innerHTML = "";
  ABILITY_KEYS.forEach((key, i) => (standardAssignment[key] = STANDARD_ARRAY[i]));

  for (const key of ABILITY_KEYS) {
    const row = document.createElement("div");
    row.className = "cc-ability-row";
    const label = document.createElement("label");
    label.textContent = ABILITY_LABELS[key];
    const select = document.createElement("select");
    select.dataset.ability = key;
    select.className = "cc-standard-select";
    // Chaque select liste TOUJOURS les 6 valeurs (pas de filtrage) : choisir
    // une valeur déjà utilisée ailleurs échange les deux caractéristiques
    // plutôt que de la retirer des autres listes.
    for (const v of STANDARD_ARRAY) {
      const opt = document.createElement("option");
      opt.value = v;
      opt.textContent = v;
      select.appendChild(opt);
    }
    select.value = standardAssignment[key];
    select.addEventListener("change", () => {
      onStandardSelectChange(key, select);
      updateSubmitState();
    });
    row.appendChild(label);
    row.appendChild(select);
    els.abilityStandard.appendChild(row);
  }
}

function onStandardSelectChange(changedKey, changedSelect) {
  const newValue = parseInt(changedSelect.value, 10);
  const oldValue = standardAssignment[changedKey];
  const swapKey = ABILITY_KEYS.find((k) => k !== changedKey && standardAssignment[k] === newValue);

  standardAssignment[changedKey] = newValue;
  if (swapKey) {
    standardAssignment[swapKey] = oldValue;
    const swapSelect = els.abilityStandard.querySelector(`select[data-ability="${swapKey}"]`);
    if (swapSelect) swapSelect.value = oldValue;
  }
}

function renderAbilityPointBuy() {
  els.abilityPointBuy.innerHTML = "";
  for (const key of ABILITY_KEYS) {
    const row = document.createElement("div");
    row.className = "cc-ability-row";
    const label = document.createElement("label");
    label.textContent = ABILITY_LABELS[key];
    const input = document.createElement("input");
    input.type = "number";
    input.min = 8;
    input.max = 15;
    input.value = 8;
    input.dataset.ability = key;
    input.className = "cc-pointbuy-input";
    input.addEventListener("input", () => {
      updatePointBuyBudget();
      updateSubmitState();
    });
    row.appendChild(label);
    row.appendChild(input);
    els.abilityPointBuy.appendChild(row);
  }
  updatePointBuyBudget();
}

function updatePointBuyBudget() {
  const inputs = [...els.abilityPointBuy.querySelectorAll("input")];
  let total = 0;
  let invalid = false;
  for (const input of inputs) {
    const score = parseInt(input.value, 10);
    if (!Number.isInteger(score) || score < 8 || score > 15) {
      invalid = true;
      continue;
    }
    total += POINT_BUY_COST[score];
  }
  const remaining = POINT_BUY_BUDGET - total;
  els.abilityBudgetLine.textContent = invalid
    ? "Scores invalides (doivent être entre 8 et 15)."
    : `Points d'achat : ${total} / ${POINT_BUY_BUDGET} utilisés (${remaining} restants).`;
  els.abilityBudgetLine.classList.toggle("over", invalid || remaining < 0);
}

function currentAbilityMethod() {
  return document.querySelector('input[name="ability-method"]:checked').value;
}

function updateAbilityMethodVisibility() {
  const method = currentAbilityMethod();
  els.abilityStandard.hidden = method !== "standard";
  els.abilityPointBuy.hidden = method !== "pointBuy";
  els.abilityBudgetLine.style.display = method === "pointBuy" ? "block" : "none";
}

function currentAbilityScores() {
  const method = currentAbilityMethod();
  const container = method === "standard" ? els.abilityStandard : els.abilityPointBuy;
  const scores = {};
  for (const el of container.querySelectorAll("[data-ability]")) {
    scores[el.dataset.ability] = parseInt(el.value, 10);
  }
  return scores;
}

function isAbilitySelectionValid() {
  const method = currentAbilityMethod();
  if (method === "standard") return true; // structurellement toujours valide, voir rebuildStandardOptions
  const inputs = [...els.abilityPointBuy.querySelectorAll("input")];
  let total = 0;
  for (const input of inputs) {
    const score = parseInt(input.value, 10);
    if (!Number.isInteger(score) || score < 8 || score > 15) return false;
    total += POINT_BUY_COST[score];
  }
  return total <= POINT_BUY_BUDGET;
}

// --- Sorts de départ ---------------------------------------------------

function startingSpellsKnown() {
  const cls = currentClass();
  return cls ? cls.startingSpellsKnown || 0 : 0;
}

function renderSpellSection() {
  const count = startingSpellsKnown();
  selectedSpellIds = new Set();
  els.spellList.innerHTML = "";

  if (count <= 0) {
    els.spellSection.hidden = true;
    return;
  }
  els.spellSection.hidden = false;

  const classId = els.classSelect.value;
  const candidates = Object.values(spellsData)
    .filter((s) => s.level <= 1 && (s.classes || []).some((c) => c.index === classId))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const spell of candidates) {
    const li = document.createElement("li");
    li.className = "cc-item-row";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = spell.index;
    checkbox.addEventListener("change", () => onSpellCheckChange(checkbox, count));
    const name = document.createElement("span");
    name.className = "cc-item-name";
    name.textContent = `${spell.name}${spell.level === 0 ? " (mineur)" : ""}`;
    li.appendChild(checkbox);
    li.appendChild(name);
    els.spellList.appendChild(li);
  }
  updateSpellRemainingLabel(count);
}

function onSpellCheckChange(checkbox, maxCount) {
  if (checkbox.checked) selectedSpellIds.add(checkbox.value);
  else selectedSpellIds.delete(checkbox.value);

  const checkboxes = [...els.spellList.querySelectorAll('input[type="checkbox"]')];
  for (const c of checkboxes) {
    c.disabled = !c.checked && selectedSpellIds.size >= maxCount;
  }
  updateSpellRemainingLabel(maxCount);
  updateSubmitState();
}

function updateSpellRemainingLabel(maxCount) {
  els.spellRemaining.textContent = `${selectedSpellIds.size} / ${maxCount} sorts choisis.`;
}

// --- Équipement de départ ------------------------------------------------

// Doublon d'affichage de systems/dnd5e/character-builder.js#normalizeCostToGp.
function normalizeCostToGp(cost) {
  const perGp = { cp: 0.01, sp: 0.1, gp: 1 };
  return cost.quantity * (perGp[cost.unit] ?? 0);
}

function equipmentBudget() {
  const cls = currentClass();
  return cls ? cls.startingGold || 0 : 0;
}

// Tooltip au survol d'un objet d'équipement — réutilise les classes CSS déjà
// définies dans style.css (.item-tooltip*) pour le panneau d'inventaire en
// jeu (public/game.js#showItemTooltip), adapté ici à la forme brute
// d'equipment.json plutôt qu'au catalogue normalisé (getItemCatalog côté
// serveur), puisque cet éditeur travaille directement sur les données SRD.
const equipmentTooltip = document.createElement("div");
equipmentTooltip.className = "item-tooltip";
equipmentTooltip.hidden = true;
document.body.appendChild(equipmentTooltip);

function buildEquipmentTooltipLines(item) {
  const lines = [];
  const category = item.equipmentCategory?.index;
  if (category === "weapon" && item.damage) {
    lines.push(`Dégâts : ${item.damage.damageDice} (${item.damage.damageType?.name || "?"})`);
    if (item.properties?.length) lines.push(`Propriétés : ${item.properties.map((p) => p.name).join(", ")}`);
    if (item.range) lines.push(`Portée : ${item.range.normal}${item.range.long ? `/${item.range.long}` : ""} pieds`);
  } else if (category === "armor") {
    if (item.armorClass) lines.push(`Classe d'armure : ${item.armorClass.base}${item.armorClass.dexBonus ? " + DEX" : ""}`);
    if (item.strMinimum) lines.push(`Prérequis : Force ≥ ${item.strMinimum}`);
    if (item.stealthDisadvantage) lines.push("Désavantage en discrétion");
  } else if (category === "mounts-and-vehicles" && item.speed) {
    lines.push(`Vitesse : ${item.speed.quantity} ${item.speed.unit}`);
    if (item.capacity) lines.push(`Capacité : ${item.capacity}`);
  }
  if (item.weight) lines.push(`Poids : ${item.weight} lb`);
  lines.push(`Prix : ${item.cost.quantity} ${item.cost.unit}`);
  return lines;
}

function showEquipmentTooltip(row, item) {
  equipmentTooltip.innerHTML = "";

  const title = document.createElement("p");
  title.className = "item-tooltip-title";
  title.textContent = item.name;
  equipmentTooltip.appendChild(title);

  // Seuls les outils portent une description SRD (desc[]) dans
  // equipment.json — armes/armures/équipement courant n'en ont pas.
  if (Array.isArray(item.desc) && item.desc.length > 0) {
    const desc = document.createElement("p");
    desc.className = "item-tooltip-desc";
    desc.textContent = item.desc.join(" ");
    equipmentTooltip.appendChild(desc);
  }

  const stats = document.createElement("ul");
  stats.className = "item-tooltip-stats";
  for (const line of buildEquipmentTooltipLines(item)) {
    const li = document.createElement("li");
    li.textContent = line;
    stats.appendChild(li);
  }
  equipmentTooltip.appendChild(stats);

  equipmentTooltip.hidden = false;
  const rect = row.getBoundingClientRect();
  equipmentTooltip.style.top = `${rect.top}px`;
  equipmentTooltip.style.left = `${rect.right + 8}px`;
}

function hideEquipmentTooltip() {
  equipmentTooltip.hidden = true;
}

function renderEquipmentList() {
  hideEquipmentTooltip();
  els.equipmentList.innerHTML = "";
  selectedEquipmentIds = new Set();
  const budget = equipmentBudget();
  // Ne propose que les objets dans la limite du budget de départ de la
  // classe (ex. 100 po → seuls les objets à 100 po ou moins apparaissent) —
  // évite d'afficher des objets impossibles à s'offrir de toute façon.
  const items = Object.values(equipmentData).filter((item) => normalizeCostToGp(item.cost) <= budget);

  // Regroupement catégorie -> sous-catégorie -> objets, dans l'ordre fixe de
  // EQUIPMENT_CATEGORY_LABELS plutôt que l'ordre d'apparition dans les
  // données (stable d'un rendu à l'autre).
  const grouped = {};
  for (const item of items) {
    const category = item.equipmentCategory?.index || "autre";
    const subcategory = equipmentSubcategoryName(item);
    grouped[category] ??= {};
    grouped[category][subcategory] ??= [];
    grouped[category][subcategory].push(item);
  }

  for (const category of Object.keys(EQUIPMENT_CATEGORY_LABELS)) {
    const subcategories = grouped[category];
    if (!subcategories) continue; // rien sous le budget dans cette catégorie

    const categoryDetails = document.createElement("details");
    categoryDetails.className = "cc-equipment-category";
    const categorySummary = document.createElement("summary");
    const categoryCount = Object.values(subcategories).reduce((n, list) => n + list.length, 0);
    categorySummary.textContent = `${EQUIPMENT_CATEGORY_LABELS[category]} (${categoryCount})`;
    categoryDetails.appendChild(categorySummary);

    for (const [subcategory, subItems] of Object.entries(subcategories).sort((a, b) => a[0].localeCompare(b[0]))) {
      const subDetails = document.createElement("details");
      subDetails.className = "cc-equipment-subcategory";
      const subSummary = document.createElement("summary");
      subSummary.textContent = `${EQUIPMENT_SUBCATEGORY_LABELS[subcategory] || subcategory} (${subItems.length})`;
      subDetails.appendChild(subSummary);

      const list = document.createElement("ul");
      list.className = "cc-item-list";
      for (const item of subItems.sort((a, b) => a.name.localeCompare(b.name))) {
        const li = document.createElement("li");
        li.className = "cc-item-row";
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.value = item.index;
        checkbox.addEventListener("change", () => {
          if (checkbox.checked) selectedEquipmentIds.add(item.index);
          else selectedEquipmentIds.delete(item.index);
          updateEquipmentBudgetLine();
          updateSubmitState();
        });
        const name = document.createElement("span");
        name.className = "cc-item-name";
        name.textContent = item.name;
        const cost = document.createElement("span");
        cost.className = "cc-item-cost";
        cost.textContent = `${item.cost.quantity} ${item.cost.unit}`;
        li.appendChild(checkbox);
        li.appendChild(name);
        li.appendChild(cost);
        li.addEventListener("mouseenter", () => showEquipmentTooltip(li, item));
        li.addEventListener("mouseleave", hideEquipmentTooltip);
        list.appendChild(li);
      }
      subDetails.appendChild(list);
      categoryDetails.appendChild(subDetails);
    }
    els.equipmentList.appendChild(categoryDetails);
  }
  updateEquipmentBudgetLine();
}

function equipmentTotalCost() {
  let total = 0;
  for (const id of selectedEquipmentIds) {
    const item = equipmentData[id];
    if (item) total += normalizeCostToGp(item.cost);
  }
  return total;
}

function updateEquipmentBudgetLine() {
  const budget = equipmentBudget();
  const total = equipmentTotalCost();
  els.equipmentBudgetLine.textContent = `Budget : ${total.toFixed(2)} po utilisés sur ${budget} po.`;
  els.equipmentBudgetLine.classList.toggle("over", total > budget);
}

// --- Soumission --------------------------------------------------------

function updateSubmitState() {
  const nameOk = els.nameInput.value.trim().length > 0;
  const abilityOk = isAbilitySelectionValid();
  const equipmentOk = equipmentTotalCost() <= equipmentBudget();
  const cls = currentClass();
  const skillChoicesOk = skillChoiceBlocks(cls || {}).every((block) => {
    const chosenForBlock = chosenSkillIds.filter((id) =>
      block.from.options.some((o) => o.item.index.replace(/^skill-/, "") === id),
    );
    return chosenForBlock.length === block.choose;
  });
  const spellsOk = selectedSpellIds.size <= startingSpellsKnown();
  const expertiseOk = chosenExpertiseIds.length === expertiseSlotsAtCreation();

  els.submitBtn.disabled = !(nameOk && abilityOk && equipmentOk && skillChoicesOk && spellsOk && expertiseOk);
}

async function onSubmit(event) {
  event.preventDefault();
  els.submitErrors.innerHTML = "";

  const formData = new FormData();
  formData.append("name", els.nameInput.value.trim());
  formData.append("classId", els.classSelect.value);
  formData.append("backgroundId", els.backgroundSelect.value);
  formData.append("abilityScoreMethod", currentAbilityMethod());
  formData.append("abilityScores", JSON.stringify(currentAbilityScores()));
  formData.append("chosenProficiencies", JSON.stringify(chosenSkillIds));
  formData.append("expertiseChoices", JSON.stringify(chosenExpertiseIds));
  if (els.classSelect.value === "ranger") {
    formData.append("favoredEnemyChoice", els.favoredEnemySelect.value);
  }
  formData.append("spellsKnown", JSON.stringify([...selectedSpellIds]));
  formData.append("equipment", JSON.stringify([...selectedEquipmentIds]));
  if (portraitFile) formData.append("portrait", portraitFile);

  els.submitBtn.disabled = true;
  els.submitBtn.textContent = "Création…";

  try {
    const res = await fetch(`/admin/campaigns/${CAMPAIGN_ID}/characters/create`, {
      method: "POST",
      body: formData,
    });
    const data = await res.json();
    if (!res.ok) {
      renderSubmitErrors(data.errors || [data.error || "Erreur inconnue."]);
      return;
    }
    els.form.style.display = "none";
    els.success.style.display = "block";
  } catch {
    renderSubmitErrors(["Impossible de contacter le serveur."]);
  } finally {
    els.submitBtn.disabled = false;
    els.submitBtn.textContent = "Créer le personnage";
    updateSubmitState();
  }
}

function renderSubmitErrors(errors) {
  els.submitErrors.innerHTML = "";
  for (const e of errors) {
    const li = document.createElement("li");
    li.textContent = e;
    els.submitErrors.appendChild(li);
  }
}

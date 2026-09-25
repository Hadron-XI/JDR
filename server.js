// Serveur Express principal — routes, SSE, broadcast.

require("dotenv").config();
const path = require("path");
const fs = require("fs");
const express = require("express");

const {
  gameState,
  resetState,
  clearState,
  setupPlayers,
  restoreState,
  PLAYER_COLORS,
  nextInstanceId,
  loadCampaign,
  checkLevelUp,
  advanceTurn,
  getActiveCombatParticipant,
  resolveDeathSave,
  campaignDeathFields,
  clearDeathSaveState,
  applyHeal,
  activateWildShape,
  revertWildShape,
  breakConcentration,
  walletValueCp,
  setWalletValueCp,
  grantItem,
} = require("./game-state");
const { askGM, openingNarration, stripTags, buildSystemPrompt, resolveMonsterTurn, resolveTurnUndead, resolveHideBonusAction, resolveRageBonusAction, resolveBardicInspirationBonusAction, resolveSecondWindBonusAction, resolveOffhandAttackBonusAction, resolveMartialArtsStrikeBonusAction, resolvePatientDefenseBonusAction, resolveStepOfTheWindBonusAction } = require("./gm");
const mjProviders = require("./mj-providers");
const { SCENARIOS } = require("./scenario");
const legerSystem = require("./systems/leger");
const dnd5eSystem = require("./systems/dnd5e");
const dnd5eData = require("./systems/dnd5e/data");
const dnd5eRules = require("./systems/dnd5e/rules-engine");
const dnd5eResources = require("./systems/dnd5e/resources");
const dnd5eExpertise = require("./systems/dnd5e/expertise");
const dnd5eFavoredEnemy = require("./systems/dnd5e/favored-enemy");
const dnd5eMetamagic = require("./systems/dnd5e/metamagic");
const dnd5eReactions = require("./systems/dnd5e/reactions");
const dnd5eWildShape = require("./systems/dnd5e/wild-shape");
const dnd5eSubclassFeatures = require("./systems/dnd5e/subclass-features");
const { validateCharacterImport } = require("./systems/dnd5e/validate-character-import");
const startingGold = require("./systems/dnd5e/data/starting-gold.json");
const characterBuilder = require("./systems/dnd5e/character-builder");
const dnd5eCurrency = require("./systems/dnd5e/currency");
const multer = require("multer");

const CLASSES = legerSystem.getClasses();
const db = require("./db");

// Catalogue d'objets actif : léger (arme/armure/anneau/potion/nourriture/
// parchemin) ou dnd5e (weapon/armor/gear/magic, voir systems/dnd5e/index.js)
// selon gameState.systemId — jamais figé au démarrage du serveur, une
// campagne dnd5e peut être chargée après coup (loadCampaign()).
function getItemCatalog() {
  return gameState.systemId === "dnd5e" ? dnd5eSystem.getItems() : legerSystem.getItems();
}

// Catégories équipables (arme/armure) par système — les anneaux (léger) et
// objets magiques (dnd5e, catégorie "magic") ne s'équipent pas : ils n'ont
// aucun effet mécanique codé (voir computePlayerArmorClass/getEquippedWeapon
// dans game-state.js, qui ne lisent que weapon/armor mondains dnd5e).
function equippableCategories() {
  return gameState.systemId === "dnd5e" ? ["weapon", "armor"] : ["arme", "armure", "anneau"];
}

// Emplacement d'équipement d'un objet — un bouclier dnd5e partage la
// catégorie "armor" avec les armures de corps dans le catalogue normalisé,
// mais occupe un emplacement distinct (on peut porter une armure ET un
// bouclier simultanément, voir computePlayerArmorClass).
function equipSlot(item) {
  if (item.category === "armor" && item.armor?.armorCategory === "Shield") return "shield";
  return item.category;
}

// Emplacements exclusifs (un seul objet équipé à la fois) — à l'inverse des
// anneaux (léger) ou objets magiques portés (dnd5e), qui peuvent se cumuler.
const EXCLUSIVE_EQUIP_SLOTS = new Set(["arme", "armure", "weapon", "armor", "shield"]);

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
        // character/emoji : système léger uniquement. classId/level : dnd5e
        // uniquement. L'un des deux groupes est toujours vide selon le système actif.
        { name: p.name, character: p.character, emoji: p.emoji, color: p.color, classId: p.classId, level: p.level },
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

// Debug/vérification (scénarios enrichis, voir
// docs/plans/scenarios-enrichis-scenes-pnj.md) — renvoie la progression du
// réseau de scènes/PNJ telle quelle, pour vérifier en jeu qu'une balise MJ a
// bien été appliquée sans avoir à interroger la base.
app.get("/api/scenario-progress", (_req, res) => {
  res.json(gameState.scenarioProgress);
});

// L'éditeur de création de personnage (character-creator.js) a besoin des
// catalogues dnd5e même quand aucune partie dnd5e n'est actuellement chargée
// en mémoire (gameState.systemId) — c'est justement le cas pendant la
// préparation d'une campagne pas encore démarrée/reprise. `?system=dnd5e`
// force ce catalogue indépendamment de la partie en cours, sans changer le
// comportement existant pour game.js (qui n'envoie jamais ce paramètre et
// reste donc calé sur la partie réellement active).
function wantsDnd5e(req) {
  return req.query.system === "dnd5e" || gameState.systemId === "dnd5e";
}

// Classes disponibles (pour le formulaire admin). Enrichies (dnd5e
// uniquement) de startingGold/startingSpellsKnown pour l'éditeur de création
// de personnage (phase 3) — construit un nouvel objet à chaque requête,
// jamais de mutation du catalogue mis en cache par systems/dnd5e/data/index.js.
app.get("/api/classes", (req, res) => {
  if (!wantsDnd5e(req)) return res.json(CLASSES);
  const classes = dnd5eSystem.getClasses();
  const enriched = Object.fromEntries(
    Object.entries(classes).map(([id, cls]) => [
      id,
      {
        ...cls,
        startingGold: startingGold[id] ?? null,
        startingSpellsKnown: dnd5eRules.startingSpellsKnown(id),
      },
    ]),
  );
  res.json(enriched);
});

// Équipement mondain SRD brut (phase 3, éditeur de création) — forme cost
// {quantity, unit} exploitée par character-builder.js#normalizeCostToGp,
// contrairement à /api/items qui combine equipment+magic-items avec un prix
// déjà formaté en chaîne (affichage joueur, pas calcul de budget).
app.get("/api/equipment", (req, res) => {
  res.json(wantsDnd5e(req) ? dnd5eData.get("equipment") : {});
});

// Catalogue des objets (pour le panneau d'inventaire joueur).
app.get("/api/items", (_req, res) => res.json(getItemCatalog()));

// Catalogue des sorts SRD (sélecteur de sort du joueur, phase 7) — vide en
// système léger, qui n'a pas de notion de sorts.
app.get("/api/spells", (req, res) => {
  res.json(wantsDnd5e(req) ? dnd5eData.get("spells") : {});
});

// Catalogue des talents SRD (choix ASI/talent à la montée de niveau, phase 10).
app.get("/api/feats", (req, res) => {
  res.json(wantsDnd5e(req) ? dnd5eData.get("feats") : {});
});

// Historiques de personnage (background), écrits à la main (voir data/backgrounds.json)
// — utilisé par l'éditeur de création de personnage.
app.get("/api/backgrounds", (req, res) => {
  res.json(wantsDnd5e(req) ? dnd5eData.get("backgrounds") : {});
});

// Invocations occultes (Occultiste, phase 19) — catalogue écrit à la main,
// pas un import SRD (voir systems/dnd5e/data/invocations.json).
app.get("/api/invocations", (_req, res) => {
  res.json(gameState.systemId === "dnd5e" ? dnd5eData.get("invocations") : {});
});

// Formes disponibles en Forme sauvage (Druide, docs/adr/classes/druid.md
// volet 2) — contrairement aux autres catalogues ci-dessus, PAS un dump
// intégral filtré côté client : data/monsters.json n'est jamais exposé tel
// quel au client (spoilerait les stats des adversaires potentiels, ~1,3 Mo,
// voir la remarque de conception docs/adr/systemes_jeu_multiples/01-*.md).
// Réponse filtrée et allégée au niveau demandé, uniquement les champs utiles
// à un sélecteur de forme.
app.get("/api/wild-shape-forms", (req, res) => {
  if (gameState.systemId !== "dnd5e") return res.json([]);
  const level = parseInt(req.query.level, 10);
  if (!Number.isInteger(level) || level < 1 || level > 20) {
    return res.status(400).json({ error: "Paramètre level invalide." });
  }
  const forms = dnd5eWildShape.availableWildShapeForms(level).map((m) => ({
    id: m.index,
    name: m.name,
    challengeRating: m.challengeRating,
    hitPoints: m.hitPoints,
    armorClass: m.armorClass?.[0]?.value ?? 10,
    speed: m.speed,
  }));
  res.json(forms);
});

// Systèmes de jeu disponibles (contrat commun systems/*).
app.get("/api/systems", (_req, res) => {
  res.json([
    { id: legerSystem.id, label: legerSystem.label },
    { id: dnd5eSystem.id, label: dnd5eSystem.label },
  ]);
});

// Fournisseurs MJ disponibles (Claude ou Ollama, voir mj-providers/) — même
// forme que /api/systems ci-dessus.
app.get("/api/mj-providers", (_req, res) => {
  res.json(mjProviders.listProviders());
});

// Préférence d'hôte persistée pour le fournisseur MJ (settings, comme
// autosave_enabled) — utilisée par admin.js pour présélectionner le sélecteur
// au chargement de la page.
app.get("/admin/mj-provider", (_req, res) => {
  res.json({ id: db.getSetting("mj_provider") || "anthropic" });
});

// Préférence d'hôte persistée pour le mode développeur — même rôle que
// /admin/mj-provider ci-dessus, présélectionne la case à cocher dans admin.js.
app.get("/admin/dev-mode", (_req, res) => {
  res.json({ enabled: db.getSetting("dev_mode") === "1" });
});

// Vérification légère de joignabilité d'un fournisseur avant de démarrer une
// partie (utile surtout pour Ollama sur une autre machine du réseau, voir
// docs/plans/integration-mj-local-ollama.md) — Claude n'a pas de checkHealth
// dédié, toujours considéré joignable du point de vue réseau local.
app.get("/api/mj-provider-health", async (req, res) => {
  let provider;
  try {
    provider = mjProviders.getProvider(req.query.id);
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
  if (typeof provider.checkHealth !== "function") {
    return res.json({ ok: true });
  }
  res.json(await provider.checkHealth());
});

// Valide un id de fournisseur MJ envoyé par l'admin (repli sur la préférence
// persistée si absent), le persiste comme nouvelle préférence d'hôte, et le
// renvoie — utilisé par les 3 routes qui démarrent/reprennent une partie.
function resolveMjProviderId(bodyValue) {
  const id = bodyValue || db.getSetting("mj_provider") || "anthropic";
  if (!mjProviders.listProviders().some((p) => p.id === id)) {
    throw new Error(`Fournisseur MJ inconnu : "${id}"`);
  }
  db.setSetting("mj_provider", id);
  return id;
}

// Valide/persiste le réglage "mode développeur" envoyé par l'admin (repli sur
// la préférence persistée si absent) — même principe que resolveMjProviderId
// ci-dessus, utilisé par les 3 mêmes routes.
function resolveDevMode(bodyValue) {
  const enabled = bodyValue == null ? db.getSetting("dev_mode") === "1" : !!bodyValue;
  db.setSetting("dev_mode", enabled ? "1" : "0");
  return enabled;
}

// Campagnes dnd5e disponibles : fichiers campaigns/<id>.js pas encore
// démarrés (pas de ligne `campaigns` correspondante), et campagnes en base
// avec leur statut ('completed' exclue — terminée, hors du champ de la
// phase 5, pas de flux de reprise prévu pour ce statut).
app.get("/api/campaigns", (_req, res) => {
  const files = listCampaignFiles();
  const dbCampaigns = db.listCampaigns();
  const dbIds = new Set(dbCampaigns.map((c) => c.id));

  // Une campagne gagne une ligne `campaigns` (ensureCampaignRow) dès le
  // premier personnage importé/créé, bien avant que "Démarrer la campagne"
  // ne soit cliqué — avoir une ligne en base ne veut donc pas dire que la
  // partie a réellement commencé. `last_played_at` n'est renseigné que par
  // loadCampaign() (démarrage ou reprise, voir game-state.js), c'est le
  // signal fiable : une campagne encore en préparation (personnages ajoutés
  // mais jamais démarrée/reprise) reste "available", avec ses personnages
  // déjà enregistrés exposés pour que l'admin les retrouve en revenant sur
  // cette page (voir public/admin.js#selectCampaign).
  const dbCampaignsById = Object.fromEntries(dbCampaigns.map((c) => [c.id, c]));
  const isDraft = (id) => !dbCampaignsById[id] || dbCampaignsById[id].last_played_at == null;

  const available = files
    .filter((c) => isDraft(c.id))
    .map((c) => ({
      id: c.id,
      title: c.title,
      synopsis: c.synopsis,
      pregens: (c.pregens || []).map((pg) => ({ id: pg.id, name: pg.name, class: pg.class, level: pg.level })),
      existingCharacters: dbIds.has(c.id)
        ? db.listCampaignCharacters(c.id).map((ch) => ({
            playerSlug: ch.player_slug,
            name: ch.name,
            class: ch.class,
            level: ch.level,
            source: ch.source,
          }))
        : [],
    }));

  const inProgress = dbCampaigns
    .filter((c) => c.status !== "completed" && c.last_played_at != null)
    .map((c) => ({
      id: c.id,
      name: c.name,
      status: c.status,
      lastPlayedAt: c.last_played_at,
      characters: db.listCampaignCharacters(c.id).map((ch) => ({
        playerSlug: ch.player_slug,
        name: ch.name,
        class: ch.class,
        level: ch.level,
        portraitUrl: ch.portraitUrl,
      })),
    }));

  res.json({ available, inProgress });
});

// Configuration d'une nouvelle partie.
// Body: { players: [{ name: string, classId: string }] }
app.post("/admin/setup", (req, res) => {
  const { players, scenarioId, mjProviderId, devMode } = req.body || {};
  if (!Array.isArray(players) || players.length < 1 || players.length > 6) {
    return res.status(400).json({ error: "Il faut entre 1 et 6 joueurs." });
  }
  if (!scenarioId || !SCENARIOS[scenarioId]) {
    return res.status(400).json({ error: "Scénario invalide ou manquant." });
  }
  let resolvedMjProviderId;
  try {
    resolvedMjProviderId = resolveMjProviderId(mjProviderId);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  const resolvedDevMode = resolveDevMode(devMode);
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

  setupPlayers(configs, SCENARIOS[scenarioId], resolvedMjProviderId, resolvedDevMode);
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

// --- Campagnes dnd5e ---------------------------------------------------------
// Voir docs/adr/systemes_jeu_multiples/05-phase-5-integration-admin-joueur.md.
// Pas d'éditeur graphique : les fichiers campaigns/<id>.js restent écrits à
// la main (voir README.md, rubrique "Outils d'auteur").

const CAMPAIGNS_DIR = path.join(__dirname, "campaigns");

// Portraits de personnages créés via l'éditeur (docs/adr/creations-et-niveaux/
// 04-phase-4-route-creation-et-persistance.md) — fichiers utilisateur, jamais
// versionnés (voir .gitignore), comme data/saves.db.
const CHARACTER_UPLOADS_DIR = path.join(__dirname, "public", "uploads", "characters");
if (!fs.existsSync(CHARACTER_UPLOADS_DIR)) {
  fs.mkdirSync(CHARACTER_UPLOADS_DIR, { recursive: true });
}

const characterPortraitUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, CHARACTER_UPLOADS_DIR),
    filename: (req, file, cb) => {
      const slugSource = (req.body?.name && toSlug(req.body.name)) || "personnage";
      cb(null, `${slugSource}-${Date.now()}${path.extname(file.originalname)}`);
    },
  }),
});

// Fichiers campaigns/<id>.js disponibles, hors fichiers préfixés `_`
// (réservés aux modèles non jouables — voir campaigns/_exemple.js).
function listCampaignFiles() {
  if (!fs.existsSync(CAMPAIGNS_DIR)) return [];
  return fs
    .readdirSync(CAMPAIGNS_DIR)
    .filter((f) => f.endsWith(".js") && !f.startsWith("_"))
    .map((f) => getCampaignFile(f.replace(/\.js$/, "")));
}

// Relit un fichier de campagne à chaque appel (jamais mis en cache) — cohérent
// avec loadCampaign() (game-state.js), qui fait de même pour le contenu narratif.
function getCampaignFile(campaignId) {
  const campaignFilePath = path.join(CAMPAIGNS_DIR, `${campaignId}.js`);
  if (!fs.existsSync(campaignFilePath)) return null;
  delete require.cache[require.resolve(campaignFilePath)];
  return require(campaignFilePath);
}

// Crée la ligne `campaigns` si elle n'existe pas encore (première importation
// ou premier pregen assigné à une campagne pas encore démarrée) — idempotent.
function ensureCampaignRow(campaignId, campaignFile) {
  if (!db.getCampaign(campaignId)) {
    db.createCampaign(campaignId, campaignFile.title, `campaigns/${campaignId}.js`);
  }
}

// Construit l'inventaire de départ (dnd5e) d'un personnage à partir de la
// liste d'équipement d'un pregen ou d'un import — mêmes champs que l'inventaire
// léger (instanceId/itemId/quantity/equipped/state) pour rester compatible
// avec le reste du code (findInventoryInstance, etc.).
function buildDnd5eInventory(equipment = []) {
  return equipment.map((e, i) => ({
    instanceId: `${e.itemId}-${i + 1}`,
    itemId: e.itemId,
    quantity: e.quantity || 1,
    equipped: !!e.equipped,
    state: {},
  }));
}

// Coût total (en pièces de cuivre) d'une liste d'équipement de départ —
// accepte aussi bien un tableau d'itemId (characters/create) qu'un tableau
// d'objets {itemId, quantity} (pregens/imports). Un objet hors equipment.json
// (magique, id inconnu...) compte pour 0 cp : repli raisonnable, on ne
// bloque jamais la création sur ce calcul (contrairement à
// characterBuilder.validateEquipmentBudget, qui lève une vraie erreur
// affichée à l'auteur pour le même cas).
function equipmentCostCp(equipmentEntries) {
  const rawEquipment = dnd5eData.get("equipment");
  return (equipmentEntries || []).reduce((sum, e) => {
    const itemId = typeof e === "string" ? e : e.itemId;
    const quantity = typeof e === "string" ? 1 : e.quantity || 1;
    const cost = rawEquipment[itemId]?.cost;
    return cost ? sum + dnd5eCurrency.normalizeCostToCp(cost) * quantity : sum;
  }, 0);
}

// Pécule de départ (dnd5e) : convertit l'or de classe non dépensé en
// équipement (starting-gold.json - coût de equipmentEntries) en piles de
// pièces, sous la forme d'entrées d'équipement directement concaténables
// avant buildDnd5eInventory() ci-dessus — voir systems/dnd5e/currency.js.
// `overrideGoldCp` permet à un pregen/import écrit à la main de fixer un
// montant précis plutôt que le calcul automatique (repli null).
function startingCoinEquipment(classId, equipmentEntries, overrideGoldCp = null) {
  const budgetCp =
    overrideGoldCp != null
      ? overrideGoldCp
      : Math.max(0, (startingGold[classId] || 0) * 100 - equipmentCostCp(equipmentEntries));
  return dnd5eCurrency.coinStacksForValueCp(budgetCp).map(({ itemId, quantity }) => ({ itemId, quantity, equipped: false }));
}

// Ressources de classe de départ (dnd5e) d'un personnage — enrobe les
// maximums de dnd5eResources.maxResourcesForLevel() en { current: max, max }
// pour peupler campaign_characters.resources / player.resources.
function initialResources(classId, level, abilityScores) {
  const maxes = dnd5eResources.maxResourcesForLevel(classId, level, abilityScores);
  return Object.fromEntries(Object.entries(maxes).map(([key, max]) => [key, { current: max, max }]));
}

// Palier d'emplacement de sorts le plus haut accessible à un niveau donné —
// réutilisé pour valider qu'un sort choisi/échangé à la montée de niveau est
// castable, sans dupliquer la logique de systems/dnd5e/resources.js.
function highestAccessibleSpellTier(classId, level, abilityScores) {
  const maxes = dnd5eResources.maxResourcesForLevel(classId, level, abilityScores);
  let highest = 0;
  for (const [key, max] of Object.entries(maxes)) {
    if (key.startsWith("spellSlot") && max > 0) highest = Math.max(highest, parseInt(key.slice(9), 10));
  }
  return highest;
}

// Sorts castables à volonté (sans emplacement) dérivés des invocations
// occultes connues (Occultiste, phase 19 — ex. Armure des ombres → Mage
// Armor). Dérivé à la volée plutôt que stocké sur le joueur, pour ne jamais
// désynchroniser de player.invocations (seule source de vérité).
function atWillSpellsFor(player) {
  const invocationsCatalog = dnd5eData.get("invocations");
  return (player.invocations || [])
    .map((id) => invocationsCatalog[id]?.effect)
    .filter((effect) => effect?.type === "at-will-spell")
    .map((effect) => effect.spellId);
}

// Classes qui préparent leurs sorts au jour le jour (POST /prepare-spells)
// plutôt que d'en "apprendre" un sous-ensemble figé — voir docs/adr/classes/
// wizard.md chantier 1. Le Magicien y figure aussi : knownSpells reste son
// grimoire (croît via spellsLearnedAtLevel), preparedSpells en est un
// sous-ensemble castable, distinct du grimoire complet.
const PREPARED_SPELLS_CLASSES = new Set(["cleric", "druid", "paladin", "wizard"]);

// Sorts effectivement lançables par ce joueur "aujourd'hui" — remplace la
// lecture directe de player.knownSpells au gate de POST /action. Les classes
// à sorts connus figés (hasFixedSpellsKnown) lancent depuis leur liste
// complète ; les classes préparantes ne peuvent lancer que ce qu'elles ont
// préparé, jamais tout le grimoire/toute la liste de classe d'un coup.
function castableSpellsFor(player) {
  if (dnd5eRules.hasFixedSpellsKnown(player.classId)) return player.knownSpells || [];
  // Sorts signature (Magicien niveau 20, docs/adr/classes/wizard.md
  // chantier 4) — RAW "always considered prepared", ne comptent jamais dans
  // la limite de preparedSpellsCount ; ajoutés en plus, jamais à la place.
  if (player.classId === "wizard") return [...(player.preparedSpells || []), ...(player.signatureSpells || [])];
  if (PREPARED_SPELLS_CLASSES.has(player.classId)) return player.preparedSpells || [];
  return player.knownSpells || [];
}

// Éligibilité à l'incantation rituelle (Barde/Clerc/Druide/Magicien, docs/adr/
// classes/wizard.md chantier 2) — distincte de castableSpellsFor : le
// Magicien peut lancer en rituel n'importe quel sort rituel de son grimoire
// même non préparé (c'est justement l'intérêt RAW), Clerc/Druide seulement
// s'il est actuellement préparé, Barde s'il est simplement connu (pas de
// distinction préparé/non préparé pour cette classe). Ensorceleur/Occultiste :
// non éligibles RAW sans talent/invocation dédiée, hors périmètre.
function ritualEligible(player, spellId) {
  if (player.classId === "wizard" || player.classId === "bard") {
    return (player.knownSpells || []).includes(spellId);
  }
  if (player.classId === "cleric" || player.classId === "druid") {
    return (player.preparedSpells || []).includes(spellId);
  }
  return false;
}

// Valide et importe un personnage (format JSON pivot, phase 2) dans une
// campagne — crée la ligne `campaigns` au besoin, avant même que la campagne
// soit finalisée par POST /admin/campaigns (ordre d'appel libre côté UI).
// Body: { character: {...} } — voir systems/dnd5e/validate-character-import.js
app.post("/admin/campaigns/:id/characters/import", (req, res) => {
  const campaignId = req.params.id;
  const { character } = req.body || {};
  if (!character || typeof character !== "object") {
    return res.status(400).json({ error: "Fichier de personnage manquant." });
  }

  const campaignFile = getCampaignFile(campaignId);
  if (!campaignFile) return res.status(404).json({ error: "Campagne introuvable." });

  const { valid, errors } = validateCharacterImport(character);
  if (!valid) {
    return res.status(400).json({ error: "Personnage invalide.", errors });
  }

  ensureCampaignRow(campaignId, campaignFile);
  const playerSlug = toSlug(character.name);

  db.upsertCampaignCharacter({
    id: `${campaignId}::${playerSlug}`,
    campaignId,
    playerSlug,
    name: character.name,
    class: character.class,
    level: character.level,
    xp: 0,
    hpMax: character.hitPoints.max,
    hpCurrent: character.hitPoints.max,
    inventory: buildDnd5eInventory([
      ...character.equipment,
      ...startingCoinEquipment(character.class, character.equipment, character.gold != null ? character.gold * 100 : null),
    ]),
    knownSpells: character.spellsKnown || [],
    resources: initialResources(character.class, character.level, character.abilityScores),
    abilityScores: character.abilityScores,
    feats: [],
    invocations: [],
    personalQuestStatus: "ongoing",
    source: "import",
  });

  res.json({ ok: true, playerSlug });
});

// Valide les compétences de classe choisies (chosenProficiencies) contre les
// blocs proficiencyChoices de classes.json ne portant que des compétences
// (options préfixées "skill-" — les blocs d'outils/instruments de classe,
// ex. Barde/Moine, sont hors périmètre du moteur de jets de compétence et
// jamais proposés par le formulaire de la phase 3, voir 02-phase-2-*.md).
function validateChosenProficiencies(chosenProficiencies, classId) {
  if (!Array.isArray(chosenProficiencies)) {
    return { valid: false, errors: ["Compétences de classe manquantes ou invalides."] };
  }
  const cls = dnd5eData.get("classes")[classId];
  const skillBlocks = (cls?.proficiencyChoices || []).filter(
    (ch) => ch.from?.options?.length > 0 && ch.from.options.every((o) => o.item?.index?.startsWith("skill-")),
  );
  const allowedIds = new Set();
  let totalChoose = 0;
  for (const block of skillBlocks) {
    totalChoose += block.choose;
    for (const opt of block.from.options) allowedIds.add(opt.item.index.replace(/^skill-/, ""));
  }

  const errors = [];
  if (chosenProficiencies.length !== totalChoose) {
    errors.push(`Nombre de compétences de classe invalide : ${chosenProficiencies.length} fournies, ${totalChoose} attendues.`);
  }
  if (new Set(chosenProficiencies).size !== chosenProficiencies.length) {
    errors.push("Compétences de classe en doublon.");
  }
  for (const id of chosenProficiencies) {
    if (!allowedIds.has(id)) errors.push(`Compétence de classe non proposée pour cette classe : "${id}".`);
  }
  return { valid: errors.length === 0, errors };
}

// Valide les sorts de départ choisis contre le catalogue et la limite
// dnd5eRules.startingSpellsKnown(classId) (phase 2/3).
function validateSpellsKnownChoice(spellsKnown, classId) {
  if (!Array.isArray(spellsKnown)) {
    return { valid: false, errors: ["Sorts de départ manquants ou invalides."] };
  }
  const spells = dnd5eData.get("spells");
  const errors = [];
  for (const spellId of spellsKnown) {
    const spell = spells[spellId];
    if (!spell) {
      errors.push(`Sort inconnu : "${spellId}".`);
      continue;
    }
    if (!(spell.classes || []).some((c) => c.index === classId)) {
      errors.push(`Le sort "${spell.name}" n'appartient pas à la liste de cette classe.`);
    }
    if (spell.level > 1) {
      errors.push(`Le sort "${spell.name}" est de niveau ${spell.level} — seuls les sorts de niveau 0 ou 1 sont autorisés à la création.`);
    }
  }
  const maxAllowed = dnd5eRules.startingSpellsKnown(classId);
  if (spellsKnown.length > maxAllowed) {
    errors.push(`Trop de sorts choisis : ${spellsKnown.length} sur ${maxAllowed} autorisés.`);
  }
  return { valid: errors.length === 0, errors };
}

// Valide le choix d'Expertise à la création (Voleur niveau 1 uniquement — le
// Barde n'a pas Expertise avant le niveau 3, jamais à la création) contre les
// compétences déjà maîtrisées — appelée APRÈS résolution de
// skillProficiencies (background + choix de classe), jamais avant, puisque le
// choix d'Expertise doit en être un sous-ensemble. Voir docs/adr/classes/rogue.md.
function validateExpertiseChoice(expertiseChoices, classId, skillProficiencies) {
  const slotsAtCreation = dnd5eExpertise.expertiseSlotsGrantedAtLevel(classId, 1);
  if (slotsAtCreation === 0) {
    return (expertiseChoices || []).length > 0
      ? { valid: false, errors: ["Cette classe n'a pas Expertise à la création."] }
      : { valid: true, errors: [] };
  }
  const errors = [];
  if (!Array.isArray(expertiseChoices) || expertiseChoices.length !== slotsAtCreation) {
    errors.push(`Sélection de ${slotsAtCreation} compétence(s) en Expertise requise.`);
  } else {
    if (new Set(expertiseChoices).size !== expertiseChoices.length) {
      errors.push("Compétences en Expertise en double.");
    }
    for (const id of expertiseChoices) {
      if (!skillProficiencies.includes(id)) {
        errors.push(`Expertise requiert une compétence déjà maîtrisée : "${id}".`);
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

// Valide le choix d'ennemi juré à la création (Rôdeur niveau 1 uniquement —
// les 2ᵉ et 3ᵉ choix arrivent en montée de niveau, POST /level-up). Voir
// docs/adr/classes/ranger.md.
function validateFavoredEnemyChoice(favoredEnemyChoice, classId) {
  if (classId !== "ranger") {
    return favoredEnemyChoice
      ? { valid: false, errors: ["Seul le Rôdeur choisit un ennemi juré à la création."] }
      : { valid: true, errors: [] };
  }
  if (!dnd5eFavoredEnemy.FAVORED_ENEMY_TYPES.includes(favoredEnemyChoice)) {
    return { valid: false, errors: [`Type d'ennemi juré invalide : "${favoredEnemyChoice}".`] };
  }
  return { valid: true, errors: [] };
}

// Crée un personnage dnd5e via l'éditeur graphique (phase 4, distinct de
// l'import JSON ci-dessus) — multipart/form-data : name, classId, backgroundId,
// abilityScoreMethod, abilityScores/chosenProficiencies/spellsKnown/equipment
// (JSON stringifiés), portrait (fichier image optionnel). Voir
// docs/adr/creations-et-niveaux/04-phase-4-route-creation-et-persistance.md.
app.post("/admin/campaigns/:id/characters/create", characterPortraitUpload.single("portrait"), (req, res) => {
  const campaignId = req.params.id;
  const cleanupUploadedFile = () => {
    if (req.file) fs.unlink(req.file.path, () => {});
  };

  const campaignFile = getCampaignFile(campaignId);
  if (!campaignFile) {
    cleanupUploadedFile();
    return res.status(404).json({ error: "Campagne introuvable." });
  }

  const { name, classId, backgroundId, abilityScoreMethod, favoredEnemyChoice } = req.body || {};
  let abilityScores, chosenProficiencies, spellsKnown, equipmentIds, expertiseChoices;
  try {
    abilityScores = JSON.parse(req.body.abilityScores || "{}");
    chosenProficiencies = JSON.parse(req.body.chosenProficiencies || "[]");
    spellsKnown = JSON.parse(req.body.spellsKnown || "[]");
    equipmentIds = JSON.parse(req.body.equipment || "[]");
    expertiseChoices = JSON.parse(req.body.expertiseChoices || "[]");
  } catch {
    cleanupUploadedFile();
    return res.status(400).json({ error: "Champs JSON invalides.", errors: ["Un des champs stringifiés (stats/compétences/sorts/équipement) n'est pas un JSON valide."] });
  }

  const errors = [];
  if (!name || typeof name !== "string" || !name.trim()) {
    errors.push("Nom manquant.");
  }
  if (!dnd5eData.get("classes")[classId]) {
    errors.push(`Classe inconnue : "${classId}".`);
  }
  if (!dnd5eData.get("backgrounds")[backgroundId]) {
    errors.push(`Historique (background) inconnu : "${backgroundId}".`);
  }
  // Les validations qui suivent supposent classId/backgroundId valides.
  if (errors.length === 0) {
    errors.push(...characterBuilder.validateAbilityScores(abilityScores, abilityScoreMethod).errors);
    errors.push(...validateChosenProficiencies(chosenProficiencies, classId).errors);
    errors.push(...validateSpellsKnownChoice(spellsKnown, classId).errors);
    errors.push(...characterBuilder.validateEquipmentBudget(equipmentIds, classId).errors);
  }

  if (errors.length > 0) {
    cleanupUploadedFile();
    return res.status(400).json({ error: "Personnage invalide.", errors });
  }

  ensureCampaignRow(campaignId, campaignFile);
  const playerSlug = toSlug(name);
  const background = dnd5eData.get("backgrounds")[backgroundId];
  const skillProficiencies = [...new Set([...(background.skillProficiencies || []), ...chosenProficiencies])];
  // Expertise (Voleur niveau 1 uniquement) — validée seulement maintenant,
  // skillProficiencies devant être résolu au préalable (voir
  // validateExpertiseChoice ci-dessus).
  const expertiseErrors = validateExpertiseChoice(expertiseChoices, classId, skillProficiencies).errors;
  if (expertiseErrors.length > 0) {
    cleanupUploadedFile();
    return res.status(400).json({ error: "Personnage invalide.", errors: expertiseErrors });
  }
  // Ennemi juré (Rôdeur niveau 1 uniquement) — docs/adr/classes/ranger.md.
  const favoredEnemyErrors = validateFavoredEnemyChoice(favoredEnemyChoice, classId).errors;
  if (favoredEnemyErrors.length > 0) {
    cleanupUploadedFile();
    return res.status(400).json({ error: "Personnage invalide.", errors: favoredEnemyErrors });
  }
  // Équipement gratuit de l'historique (background.equipment, ex. outils,
  // pack, vêtements) — distinct du budget d'or dépensé sur equipmentIds
  // ci-dessous. Sans ça, un personnage créé démarre sans les outils que son
  // historique est censé lui offrir gratuitement (SRD), contrairement aux
  // pregens de campagne où l'auteur les liste à la main dans pregen.equipment.
  const backgroundEquipment = (background.equipment || []).map((itemId) => ({ itemId, equipped: false }));
  // Équipe automatiquement le premier objet trouvé par emplacement (arme /
  // armure / bouclier — même modèle d'emplacements que equipSlot() ci-dessus,
  // mais appliqué à la forme brute d'equipment.json plutôt qu'au catalogue
  // normalisé). Sans ça, un personnage créé démarre entièrement déséquipé :
  // computePlayerArmorClass()/getEquippedWeapon() (game-state.js) ne lisent
  // que les objets `equipped`, donc la CA achetée (armure/bouclier) et l'arme
  // choisie n'auraient jamais le moindre effet en jeu. Un deuxième objet du
  // même emplacement (ex. une arme de secours) reste dans l'inventaire, non
  // équipé, comme une réserve.
  const rawEquipmentCatalog = dnd5eData.get("equipment");
  const equippedSlots = new Set();
  const equipment = equipmentIds.map((itemId) => {
    const item = rawEquipmentCatalog[itemId];
    const category = item?.equipmentCategory?.index;
    let equipped = false;
    if (category === "weapon" || category === "armor") {
      const slot = category === "armor" && item.armorCategory === "Shield" ? "shield" : category;
      if (!equippedSlots.has(slot)) {
        equipped = true;
        equippedSlots.add(slot);
      }
    }
    return { itemId, equipped };
  });
  // PV max au niveau 1 : dé de vie + modificateur de CON, même formule que
  // POST /admin/campaigns pour les pregens (le terme de progression par
  // niveau s'annule ici, level - 1 = 0).
  const conMod = dnd5eRules.abilityModifier(abilityScores.con);
  const hpMax = dnd5eData.get("classes")[classId].hitDie + conMod;
  const portraitUrl = req.file ? `/uploads/characters/${req.file.filename}` : null;

  db.upsertCampaignCharacter({
    id: `${campaignId}::${playerSlug}`,
    campaignId,
    playerSlug,
    name: name.trim(),
    class: classId,
    level: 1,
    xp: 0,
    hpMax,
    hpCurrent: hpMax,
    inventory: buildDnd5eInventory([...backgroundEquipment, ...equipment, ...startingCoinEquipment(classId, equipmentIds)]),
    knownSpells: spellsKnown,
    resources: initialResources(classId, 1, abilityScores),
    abilityScores,
    feats: [],
    invocations: [],
    personalQuestStatus: "ongoing",
    source: "created",
    portraitUrl,
    skillProficiencies,
    expertiseSkills: expertiseChoices,
    favoredEnemies: classId === "ranger" ? [favoredEnemyChoice] : [],
  });

  res.json({ ok: true, playerSlug });
});

// Démarre (ou complète) une campagne dnd5e : assigne les pregens choisis (les
// personnages importés ont déjà été enregistrés via la route ci-dessus), puis
// charge la campagne dans gameState — comme /admin/setup pour le système léger.
// Body: { campaignId, pregenIds: string[] }
app.post("/admin/campaigns", (req, res) => {
  const { campaignId, pregenIds, mjProviderId, devMode } = req.body || {};
  const campaignFile = getCampaignFile(campaignId);
  if (!campaignFile) return res.status(400).json({ error: "Campagne invalide ou manquante." });
  let resolvedMjProviderId;
  try {
    resolvedMjProviderId = resolveMjProviderId(mjProviderId);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  const resolvedDevMode = resolveDevMode(devMode);

  ensureCampaignRow(campaignId, campaignFile);

  for (const pregenId of pregenIds || []) {
    const pregen = (campaignFile.pregens || []).find((pg) => pg.id === pregenId);
    if (!pregen) return res.status(400).json({ error: `Pregen inconnu : ${pregenId}` });
    const classInfo = dnd5eData.get("classes")[pregen.class];
    if (!classInfo) return res.status(400).json({ error: `Classe inconnue pour le pregen "${pregen.id}" : ${pregen.class}` });
    const level = pregen.level || 1;
    const conMod = dnd5eRules.abilityModifier(pregen.abilityScores.con);
    // PV moyens RAW au-delà du niveau 1 : même formule que le gain fixe
    // proposé à la montée de niveau (game-state.js#checkLevelUp,
    // `Math.floor(hitDie/2)+1`), pour qu'un pregen créé directement à un
    // niveau > 1 ait les mêmes PV qu'un personnage qui y serait arrivé par XP.
    const hpMax = classInfo.hitDie + conMod + (level - 1) * (Math.floor(classInfo.hitDie / 2) + 1);
    const playerSlug = toSlug(pregen.name);

    db.upsertCampaignCharacter({
      id: `${campaignId}::${playerSlug}`,
      campaignId,
      playerSlug,
      name: pregen.name,
      class: pregen.class,
      level,
      xp: 0,
      hpMax,
      hpCurrent: hpMax,
      inventory: buildDnd5eInventory([
        ...pregen.equipment,
        ...startingCoinEquipment(pregen.class, pregen.equipment, pregen.gold != null ? pregen.gold * 100 : null),
      ]),
      // Sorts de départ optionnels (ex. Clerc/Occultiste niv.1, Paladin
      // niv.2+) : un pregen peut fournir `spellsKnown` dans son fichier de
      // campagne, sinon liste vide comme avant (personnage non lanceur, ou
      // sorts à choisir en jeu via la montée de niveau).
      knownSpells: pregen.spellsKnown || [],
      // Sorts déjà préparés au démarrage (Clerc/Druide/Paladin/Magicien) —
      // optionnel, mêmes conventions que spellsKnown ci-dessus ; sinon vide,
      // à préparer en jeu via POST /prepare-spells.
      preparedSpells: pregen.preparedSpells || [],
      // Expertise (Voleur/Barde) — optionnel, même convention que
      // preparedSpells ci-dessus (fichier de campagne écrit à la main, donc
      // non revalidé contre skillProficiencies comme à la création).
      expertiseSkills: pregen.expertiseSkills || [],
      // Réactions activées au démarrage — optionnel, même convention.
      reactionsEnabled: pregen.reactionsEnabled || [],
      // Ennemis jurés (Rôdeur) — optionnel, même convention.
      favoredEnemies: pregen.favoredEnemies || [],
      resources: initialResources(pregen.class, level, pregen.abilityScores),
      abilityScores: pregen.abilityScores,
      feats: [],
      invocations: [],
      personalQuestStatus: "ongoing",
      source: "pregen",
    });
  }

  const characterRows = db.listCampaignCharacters(campaignId);
  if (characterRows.length === 0) {
    return res.status(400).json({ error: "Aucun personnage assigné à cette campagne (ni pregen, ni import)." });
  }
  const slugs = characterRows.map((row) => row.player_slug);
  if (new Set(slugs).size !== slugs.length) {
    return res.status(400).json({ error: "Deux personnages ont le même nom (ou des noms trop similaires)." });
  }

  loadCampaign(campaignId, resolvedMjProviderId, resolvedDevMode);
  starting = false;
  broadcast({ type: "reset" });

  const origin = `${req.protocol}://${req.get("host")}`;
  res.json({
    ok: true,
    // Construit depuis gameState.players (post-loadCampaign) plutôt que
    // characterRows pour inclure la couleur assignée par loadCampaign().
    players: Object.entries(gameState.players).map(([id, p]) => ({
      id,
      name: p.name,
      color: p.color,
      url: `${origin}/${id}`,
    })),
  });
});

// Reprend une campagne existante (statut 'active'/'paused') : recharge
// gameState depuis campaigns/campaign_characters via loadCampaign() (phase 3),
// même pattern de notification que /admin/saves/:id/load.
app.post("/admin/campaigns/:id/resume", (req, res) => {
  const campaignId = req.params.id;
  const { mjProviderId, devMode } = req.body || {};
  if (!db.getCampaign(campaignId)) {
    return res.status(404).json({ error: "Campagne introuvable." });
  }

  const resolvedDevMode = resolveDevMode(devMode);
  let resolvedMjProviderId;
  try {
    resolvedMjProviderId = resolveMjProviderId(mjProviderId);
    loadCampaign(campaignId, resolvedMjProviderId, resolvedDevMode);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  starting = false;
  processing = false;
  gameState.pendingItemOffer = null;

  broadcast({ type: "reset" });
  broadcast({
    type: "snapshot",
    systemId: gameState.systemId || "leger",
    devMode: gameState.devMode,
    configured: gameState.configured,
    started: gameState.started,
    finished: gameState.finished,
    objective: gameState.objective,
    intro: gameState.scenario?.intro || "",
    title: gameState.scenario?.title || "",
    players: sanitizePlayersForBroadcast(gameState.players),
    combat: gameState.combat,
    shortRestsRemaining: gameState.shortRestsRemaining,
  });
  for (const [id, player] of Object.entries(gameState.players)) {
    sendToPlayer(id, { type: "inventory_update", inventory: player.inventory || [] });
  }

  const origin = `${req.protocol}://${req.get("host")}`;
  res.json({
    ok: true,
    players: Object.entries(gameState.players).map(([id, p]) => ({
      id,
      name: p.name,
      color: p.color,
      url: `${origin}/${id}`,
    })),
  });
  maybeStartGame();
});

// Supprime (abandonne) une campagne : son fichier campaigns/<id>.js redevient
// "disponible" (voir GET /api/campaigns, qui exclut les fichiers déjà en
// base). Si c'est la campagne actuellement chargée, on retombe sur un état
// non configuré — mêmes remises à zéro que /admin/campaigns/:id/resume.
app.delete("/admin/campaigns/:id", (req, res) => {
  const campaignId = req.params.id;
  if (!db.getCampaign(campaignId)) {
    return res.status(404).json({ error: "Campagne introuvable." });
  }

  db.deleteCampaign(campaignId);

  if (gameState.campaignId === campaignId) {
    clearState();
    starting = false;
    processing = false;
    gameState.pendingItemOffer = null;

    broadcast({ type: "reset" });
    broadcast({
      type: "snapshot",
      systemId: gameState.systemId || "leger",
      devMode: gameState.devMode,
      configured: gameState.configured,
      started: gameState.started,
      finished: gameState.finished,
      objective: gameState.objective,
      intro: gameState.scenario?.intro || "",
      title: gameState.scenario?.title || "",
      players: sanitizePlayersForBroadcast(gameState.players),
      combat: gameState.combat,
      shortRestsRemaining: gameState.shortRestsRemaining,
    });
  }

  res.json({ ok: true });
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
    if (rest.resources) {
      const defsByKey = Object.fromEntries(
        dnd5eResources.resourceDefinitionsForClass(p.classId, p.feats).map((d) => [d.key, d]),
      );
      // Nouvel objet à chaque appel — ne jamais muter player.resources, qui
      // reste { current, max } en mémoire/en base (les libellés ne sont
      // ajoutés qu'à la sérialisation, jamais stockés — voir
      // docs/adr/systemes_jeu_multiples/08-phase-8-affichage-sorts-et-ressources.md).
      rest.resources = Object.fromEntries(
        Object.entries(rest.resources).map(([key, r]) => [
          key,
          { ...r, label: defsByKey[key]?.label || key, restoredBy: defsByKey[key]?.restoredBy || null },
        ]),
      );
    }
    // Features de sous-classe débloquées (phase 26) — même logique que les
    // libellés de ressources ci-dessus : calculées à la sérialisation à
    // partir de data/levels + data/features, jamais stockées sur le joueur.
    const subclassFeatures = rest.subclass
      ? dnd5eSubclassFeatures.subclassFeaturesUpToLevel(rest.classId, rest.subclass, rest.level)
      : [];
    // Forme sauvage (Druide, docs/adr/classes/druid.md volet 7) : le nom de
    // la forme est dérivé à la sérialisation depuis le catalogue de
    // monstres, jamais stocké en double sur le joueur — même logique que
    // subclassFeatures ci-dessus.
    const wildShapeForm = rest.wildShapeForm
      ? { monsterId: rest.wildShapeForm.monsterId, name: dnd5eData.get("monsters")[rest.wildShapeForm.monsterId]?.name }
      : null;
    // Un choix de montée de niveau en attente doit survivre à une
    // reconnexion (rechargement de page) — annoté ici comme resources/label
    // ci-dessus plutôt que sur un canal dédié, pour circuler naturellement
    // dans chaque snapshot/hp_update sans code supplémentaire côté appelants.
    copy[id] = { ...rest, subclassFeatures, wildShapeForm, pendingLevelUp: gameState.pendingLevelUp[id] || null };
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
    systemId: gameState.systemId || "leger",
    devMode: gameState.devMode,
    configured: gameState.configured,
    started: gameState.started,
    finished: gameState.finished,
    objective: gameState.objective,
    intro: gameState.scenario?.intro || "",
    title: gameState.scenario?.title || "",
    players: sanitizePlayersForBroadcast(gameState.players),
    inventory: player ? gameState.players[player]?.inventory || [] : undefined,
    thinking: processing,
    combat: gameState.combat,
    shortRestsRemaining: gameState.shortRestsRemaining,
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

// Diffuse l'ouverture d'une boutique marchand si le MJ vient de poser la
// balise [BOUTIQUE:id_marchand] (gm.js#parseTags) — champ transitoire
// consommé ici, même registre que lastSkillCheckRoll/freeAction (voir POST
// /action et POST /roll, juste après chaque appel à askGM). Diffusé à TOUS
// les joueurs connectés (partie coopérative, chacun achète avec sa propre
// bourse) plutôt qu'au seul joueur dont l'action a déclenché la balise.
function broadcastPendingShopOpen() {
  if (!gameState.pendingShopOpen) return;
  const merchantId = gameState.pendingShopOpen;
  gameState.pendingShopOpen = null;
  const merchant = gameState.merchants[merchantId];
  if (!merchant) return;
  broadcast({ type: "shop_open", merchantId, name: merchant.name, stock: merchant.stock });
}

// Diffuse la trace du dernier tour MJ posée par gm.js (askGM/openingNarration/
// resolveMonsterTurn) si le mode développeur est actif — même registre que
// broadcastPendingShopOpen ci-dessus (champ transitoire consommé ici). À
// appeler immédiatement après chaque appel MJ, avant tout autre await, pour
// éviter qu'un autre tour n'écrase gameState.lastDevTrace avant diffusion.
function broadcastDevLog(label) {
  if (!gameState.devMode || !gameState.lastDevTrace) return;
  const trace = gameState.lastDevTrace;
  gameState.lastDevTrace = null;
  broadcast({ type: "dev_log", label, timestamp: Date.now(), ...trace });
}

// Formate un montant en pièces de cuivre en texte po/pa/pc (même logique que
// public/game.js#formatCp, dupliquée côté serveur pour la narration — ces
// deux implémentations n'ont pas de module partagé entre client et serveur).
function formatCp(cp) {
  if (cp <= 0) return "0 pc";
  const parts = [];
  const gp = Math.floor(cp / 100);
  const sp = Math.floor((cp % 100) / 10);
  const remainderCp = cp % 10;
  if (gp) parts.push(`${gp} po`);
  if (sp) parts.push(`${sp} pa`);
  if (remainderCp) parts.push(`${remainderCp} pc`);
  return parts.join(" ");
}

// Texte narratif du butin distribué par le dernier endCombat() (phase 29),
// ou null si rien n'a été trouvé (loot appelant garanti non-null par
// broadcastPendingCombatLoot ci-dessous, mais totalGoldGp/items peuvent être
// vides si tous les monstres vaincus n'avaient aucune table de loot).
function buildCombatLootNarration(loot) {
  const parts = [];
  if (loot.perPlayerGoldCp > 0) {
    parts.push(`${loot.totalGoldGp} po (${formatCp(loot.perPlayerGoldCp)} chacun)`);
  }
  const itemCatalog = dnd5eSystem.getItems();
  for (const grant of loot.items) {
    const name = itemCatalog[grant.itemId]?.name || grant.itemId;
    const recipient = gameState.players[grant.playerId]?.name || grant.playerId;
    parts.push(`${grant.quantity > 1 ? `${grant.quantity}× ` : ""}${name} (pour ${recipient})`);
  }
  return parts.length > 0 ? `💰 Butin de combat : ${parts.join(", ")}.` : null;
}

// Diffuse le butin distribué par le dernier endCombat() (phase 29) si le MJ
// vient de faire se terminer un combat via [COMBAT FIN] — champ transitoire
// consommé ici, même registre que broadcastPendingShopOpen ci-dessus. Un
// message narratif au groupe entier (gm_message, sur le modèle de
// buildDeathSaveNarration : résolution mécanique, pas de génération MJ) +
// un inventory_update ciblé à chaque joueur dont l'inventaire/la bourse a
// effectivement changé.
function broadcastPendingCombatLoot() {
  if (!gameState.lastCombatLoot) return;
  const loot = gameState.lastCombatLoot;
  gameState.lastCombatLoot = null;
  const text = buildCombatLootNarration(loot);
  if (!text) return;
  broadcast({ type: "combat_loot", text });
  const notifiedPlayers = new Set([...loot.goldRecipients, ...loot.items.map((g) => g.playerId)]);
  for (const playerId of notifiedPlayers) {
    const player = gameState.players[playerId];
    if (player) sendToPlayer(playerId, { type: "inventory_update", inventory: player.inventory });
  }
}

// Message de fin de partie — fins multiples (réussite/échec), voir
// docs/plans/scenarios-enrichis-scenes-pnj.md. gameState.endingId (posé par
// [FIN:id_fin], gm.js#parseTags) résout une entrée de scenario.endings ;
// [FIN] seul (endingId null, ou id inconnu) reste rétrocompatible via
// scenario.victoryMessage.
function resolveGameOverMessage() {
  const scenario = gameState.scenario || {};
  const ending = scenario.endings?.find((e) => e.id === gameState.endingId);
  return ending?.message ?? scenario.victoryMessage ?? "🏆 La partie est terminée !";
}

// Diffuse et persiste la progression du réseau de scènes/PNJ (scénarios
// enrichis) — no-op si le scénario/la campagne active n'a pas de champ
// `scenes`. Écriture DB événementielle (même point que les balises MJ sont
// appliquées), jamais sur timer — cohérent avec db.upsertCampaignCharacter.
function syncScenarioProgress() {
  if (!gameState.scenario?.scenes) return;
  if (gameState.systemId === "dnd5e" && gameState.campaignId) {
    db.updateCampaignStoryState(gameState.campaignId, gameState.scenarioProgress);
  }
  broadcast({ type: "scene_update", ...gameState.scenarioProgress });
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
    broadcastDevLog("Narration d'ouverture");
    broadcast({
      type: "gm_message",
      text: stripTags(text),
      timestamp: Date.now(),
    });
    broadcast({ type: "hp_update", players: sanitizePlayersForBroadcast(gameState.players) });
    syncScenarioProgress();
    if (gameState.pendingRollFor) {
      broadcast({ type: "roll_requested", player: gameState.pendingRollFor.player });
    }
    // Combat (dnd5e) : la narration d'ouverture peut déclencher [COMBAT DEBUT:...]
    // (ex. campagnes de test). Même traitement que dans /action : informer les
    // clients de l'ordre d'initiative et enchaîner les tours de monstres si le
    // combat démarre sur un monstre, sinon l'ordre reste bloqué à jamais sur un
    // participant qu'aucun joueur ne peut incarner.
    if (gameState.combat.active) {
      broadcast({ type: "combat_update", combat: gameState.combat });
      await runMonsterTurnsIfNeeded();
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

// --- Combat (dnd5e) ----------------------------------------------------------
// Voir docs/adr/systemes_jeu_multiples/04-phase-4-combat.md.

// Enchaîne les tours de monstres consécutifs sans attendre d'action joueur
// (un seul appel MJ IA par tour de monstre — voir la remarque de vigilance
// dans README.md). S'arrête dès que le participant actif est un joueur, que
// le combat se termine (balise [COMBAT FIN] dans la narration d'un monstre),
// ou que la partie se termine.
async function runMonsterTurnsIfNeeded() {
  while (gameState.combat.active && !gameState.finished) {
    const activeId = gameState.combat.order[gameState.combat.currentIndex];
    const participant = gameState.combat.participants.find((p) => p.id === activeId);
    if (!participant) break;
    // Filet de sécurité : un index de combat repris depuis une sauvegarde (ou
    // une partie qui a crashé juste après la mort d'un monstre) peut pointer
    // sur un monstre déjà à 0 PV sans être jamais passé par advanceTurn() —
    // on resynchronise plutôt que de le laisser agir (c'est le bug corrigé
    // ici : un monstre mort ne doit plus jamais avoir de tour).
    if (participant.kind === "monster" && participant.hp <= 0) {
      advanceTurn();
      broadcast({ type: "combat_update", combat: gameState.combat });
      continue;
    }
    if (participant.kind !== "monster") break;

    try {
      const narration = await resolveMonsterTurn(participant);
      broadcastDevLog(`Tour de ${participant.name}`);
      broadcast({ type: "gm_message", text: stripTags(narration), timestamp: Date.now() });
      broadcast({ type: "hp_update", players: sanitizePlayersForBroadcast(gameState.players) });
      broadcast({ type: "combat_update", combat: gameState.combat });
    } catch (err) {
      console.error("[GM] erreur tour de monstre :", err);
      broadcast({ type: "error", message: "Le Maître du Jeu s'emmêle en dirigeant un monstre…" });
      break; // évite une boucle infinie si l'API échoue de façon répétée
    }

    if (!gameState.combat.active || gameState.finished) break; // [COMBAT FIN] ou [FIN] émis pendant ce tour
    advanceTurn();
    broadcast({ type: "combat_update", combat: gameState.combat });
  }
  promptDeathSaveIfNeeded();
}

// Si le tour arrive sur un joueur inconscient à 0 PV encore en train
// d'agoniser (voir game-state.js#isParticipantActionable — c'est le seul cas
// où son tour est "actionnable" sans qu'il puisse soumettre une action
// normale), pose automatiquement la demande de jet de sauvegarde contre la
// mort, résolue mécaniquement par /roll (voir plus bas), jamais par le MJ IA.
function promptDeathSaveIfNeeded() {
  if (!gameState.combat.active || gameState.finished) return;
  const active = getActiveCombatParticipant();
  if (active?.kind !== "player") return;
  const player = gameState.players[active.id];
  if (!player?.dying) return;
  gameState.pendingRollFor = { player: active.id, deathSave: true };
  broadcast({ type: "roll_requested", player: active.id, deathSave: true });
}

// Narration (déterministe, jamais générée par le MJ IA) d'un jet de
// sauvegarde contre la mort — voir game-state.js#resolveDeathSave pour la
// mécanique. Appelée depuis /roll.
function buildDeathSaveNarration(player, value, result) {
  const name = player.name;
  if (result.outcome === "revive") {
    return `🎲 ${name} lance un jet de sauvegarde contre la mort : ${value} → un 20 naturel ! ${name} reprend connaissance dans un sursaut et se relève avec 1 PV !`;
  }
  const label = result.outcome === "success" ? "succès" : "échec";
  let text = `🎲 ${name} lance un jet de sauvegarde contre la mort : ${value} → ${label} (${result.successes ?? 0} succès / ${result.failures ?? 0} échecs).`;
  if (result.outcome === "stabilized") {
    text += ` ${name} se stabilise — toujours inconscient·e, mais hors de danger immédiat.`;
  }
  if (result.outcome === "death") {
    text += ` 💀 ${name} n'a pas survécu à ses blessures.`;
  }
  return text;
}

// Persiste immédiatement le nouveau statut vital d'un joueur de campagne
// dnd5e (mort/agonie/stabilisation) — comme checkLevelUp(), pour survivre à
// un crash en pleine résolution d'un jet de sauvegarde contre la mort.
function persistDeathState(playerId) {
  const player = gameState.players[playerId];
  if (!gameState.campaignId || !player?.campaignCharacterId) return;
  db.upsertCampaignCharacter({
    id: player.campaignCharacterId,
    campaignId: gameState.campaignId,
    playerSlug: playerId,
    name: player.name,
    class: player.classId,
    level: player.level,
    xp: player.xp,
    hpMax: player.maxHp,
    hpCurrent: player.hp,
    inventory: player.inventory,
    knownSpells: player.knownSpells,
    subclass: player.subclass,
    resources: player.resources,
    abilityScores: player.abilityScores,
    feats: player.feats || [],
    invocations: player.invocations || [],
    personalQuestStatus: player.personalQuestStatus,
    source: player.source,
    pendingLevelUp: gameState.pendingLevelUp[playerId] || null,
    preparedSpells: player.preparedSpells || [],
    expertiseSkills: player.expertiseSkills || [],
    reactionsEnabled: player.reactionsEnabled || [],
    favoredEnemies: player.favoredEnemies || [],
    bonusSavingThrowProficiencies: player.bonusSavingThrowProficiencies || [],
    knownMetamagic: player.knownMetamagic || [],
    fiendishResilienceType: player.fiendishResilienceType || null,
    spellMastery: player.spellMastery || null,
    signatureSpells: player.signatureSpells || [],
    ...campaignDeathFields(player),
  });
}

// --- Action joueur ---------------------------------------------------------

let processing = false;

app.post("/action", async (req, res) => {
  const { player, text, spellId, slotLevel, ritual, smiteSlotLevel, layOnHands, channelDivinity, bonusAction, stunningStrike, wildShapeActivate, recklessAttack, countercharm, actionSurge, cleansingTouch, primevalAwareness, metamagic, hurlThroughHell } = req.body || {};
  if (!player || !text || !gameState.players[player]) {
    return res.status(400).json({ error: "Paramètres invalides" });
  }
  if (!gameState.started) {
    return res.status(400).json({ error: "La partie n'a pas commencé" });
  }
  if (gameState.finished) {
    return res.status(400).json({ error: "La partie est terminée" });
  }
  // Blocage hors-tour (dnd5e uniquement) — les routes d'inventaire restent
  // accessibles à tout moment, seules /action et /roll sont gardées.
  if (gameState.combat.active && gameState.combat.order[gameState.combat.currentIndex] !== player) {
    return res.status(400).json({ error: "Ce n'est pas votre tour de combat." });
  }
  // Un joueur inconscient à 0 PV (dnd5e) ne peut soumettre aucune action —
  // son tour ne sert qu'à lancer le jet de sauvegarde contre la mort (bouton
  // d20, voir /roll). Vérifié indépendamment de l'état du combat pour couvrir
  // aussi le cas rare d'un joueur mis à 0 PV hors combat structuré (voir
  // parseTags dans gm.js) — il reste bloqué jusqu'à un soin narratif ou son
  // prochain tour de combat.
  if (gameState.players[player]?.dying) {
    return res.status(400).json({ error: "Vous êtes inconscient·e — faites votre jet de sauvegarde contre la mort (bouton d20)." });
  }

  // Au plus un champ d'action structurée par requête (phases 7/13/14/24) —
  // combiner plusieurs mécaniques dans le même tour n'a pas de sens RAW.
  const structuredFieldsCount = [spellId != null, smiteSlotLevel != null, layOnHands != null, channelDivinity != null, stunningStrike === true, wildShapeActivate != null, countercharm === true, cleansingTouch != null, primevalAwareness != null].filter(Boolean).length;
  if (structuredFieldsCount > 1) {
    return res.status(400).json({ error: "Impossible de combiner plusieurs actions structurées (sort, Châtiment Divin, Apposition des mains, Conduit Divin, Frappe étourdissante, Forme sauvage, Contre-chant, Toucher purificateur, Conscience aiguë) dans la même action." });
  }

  // Conscience aiguë (Primeval Awareness, Rôdeur niveau 3+, docs/adr/classes/
  // ranger.md) — décompte mécaniquement l'emplacement de sort choisi (même
  // validation qu'un sort normal), mais la RÉPONSE reste interprétative : le
  // MJ IA répond en s'appuyant sur le contexte du scénario, sans état de
  // monde/carte vérifiable en code (aucune position/portée modélisée).
  let primevalAwarenessSpend = null;
  if (primevalAwareness != null) {
    const p = gameState.players[player];
    if (p.classId !== "ranger" || p.level < 3) {
      return res.status(400).json({ error: "Conscience aiguë est réservée au Rôdeur de niveau 3+." });
    }
    const { slotLevel: awarenessSlotLevel } = primevalAwareness;
    const slot = p.resources?.[`spellSlot${awarenessSlotLevel}`];
    if (!slot || slot.current <= 0) {
      return res.status(400).json({ error: `Aucun emplacement de niveau ${awarenessSlotLevel} disponible.` });
    }
    primevalAwarenessSpend = { slot, slotLevel: awarenessSlotLevel };
  }

  // Toucher purificateur (Cleansing Touch, Paladin niveau 14, docs/adr/
  // classes/paladin.md) — consomme l'action entière (mutuellement exclusif
  // ci-dessus), met fin à un sort actif sur soi ou un allié consentant (pas
  // de mécanique de consentement modélisée, comme Préserver la vie/Contre-chant).
  let cleansingTouchSpend = null;
  if (cleansingTouch != null) {
    const p = gameState.players[player];
    if (p.classId !== "paladin" || p.level < 14) {
      return res.status(400).json({ error: "Le Toucher purificateur est réservé au Paladin de niveau 14+." });
    }
    if (!p.resources?.cleansingTouch || p.resources.cleansingTouch.current <= 0) {
      return res.status(400).json({ error: "Aucune charge de Toucher purificateur disponible." });
    }
    if (!gameState.combat.active) {
      return res.status(400).json({ error: "Le Toucher purificateur ne peut être invoqué qu'en combat." });
    }
    const targetParticipant = gameState.combat.participants.find((pt) => pt.id === cleansingTouch.targetId && pt.kind === "player");
    if (!targetParticipant) {
      return res.status(400).json({ error: "Cible invalide pour le Toucher purificateur." });
    }
    const effect = (targetParticipant.activeEffects || []).find((e) => e.id === cleansingTouch.effectId);
    if (!effect) {
      return res.status(400).json({ error: `${targetParticipant.name} ne porte aucun effet "${cleansingTouch.effectId}" à dissiper.` });
    }
    cleansingTouchSpend = { targetParticipant, effect };
  }

  // Contre-chant (Barde niveau 6+, docs/adr/classes/bard.md chantier F,
  // option F2) — consomme l'action entière (mutuellement exclusif ci-dessus),
  // aucune ressource à décompter. Pose l'avantage aux jets de sauvegarde sur
  // tous les alliés vivants du combat (simplification F2 : toute sauvegarde,
  // pas seulement peur/charme — voir doc), résolu plus bas après le verrou
  // processing.
  if (countercharm === true) {
    if (gameState.players[player].classId !== "bard" || gameState.players[player].level < 6) {
      return res.status(400).json({ error: "Seul un Barde de niveau 6+ peut entamer un Contre-chant." });
    }
    if (!gameState.combat.active) {
      return res.status(400).json({ error: "Le Contre-chant ne peut être entamé qu'en combat." });
    }
  }

  // Frappe étourdissante (Moine, phase 24) : validation seule ici, décompte
  // du Ki fait dans gm.js#resolvePlayerAttack (seulement sur coup confirmé
  // touché, RAW — mais payé même si le jet de sauvegarde du monstre réussit).
  if (stunningStrike === true) {
    if (gameState.players[player].classId !== "monk") {
      return res.status(400).json({ error: "Seul un Moine peut utiliser Frappe étourdissante." });
    }
    const pool = gameState.players[player].resources?.ki;
    if (!pool || pool.current <= 0) {
      return res.status(400).json({ error: "Aucun point de Ki disponible." });
    }
  }

  // Attaque téméraire (Barbare, docs/adr/classes/barbarian.md point 2) — pas
  // une action structurée mutuellement exclusive avec les autres (pas une
  // action bonus, pas de coût en ressource) : une simple déclaration libre au
  // moment d'une attaque normale, aux côtés de spellId. Sans effet si combinée
  // avec un sort (gm.js#resolvePlayerAttack l'ignore alors, !castSpell).
  if (recklessAttack === true) {
    const p = gameState.players[player];
    if (p.classId !== "barbarian" || p.level < 2) {
      return res.status(400).json({ error: "Seul un Barbare de niveau 2+ peut attaquer avec témérité." });
    }
  }

  // Précipité en Enfer (Hurl Through Hell, Occultiste Fiélon niveau 14,
  // docs/adr/classes/warlock.md 2d) — même registre que smiteSlotLevel/
  // stunningStrike : déclaration libre sur une attaque, décomptée seulement
  // sur un coup confirmé touché (voir gm.js#resolvePlayerAttack), jamais sur
  // une attaque ratée.
  if (hurlThroughHell === true) {
    const p = gameState.players[player];
    if (p.classId !== "warlock" || p.subclass !== "fiend" || p.level < 14) {
      return res.status(400).json({ error: "Précipité en Enfer est réservé à l'Occultiste Fiélon de niveau 14+." });
    }
    if (!p.resources?.hurlThroughHell || p.resources.hurlThroughHell.current <= 0) {
      return res.status(400).json({ error: "Aucune charge de Précipité en Enfer disponible." });
    }
  }

  // Action Surge (Guerrier, docs/adr/classes/fighter.md chantier 2) — une
  // action complète supplémentaire sur le même tour, pas une action bonus ni
  // une action structurée mutuellement exclusive (se combine avec n'importe
  // quelle action normale). Garde-fou RAW "une seule fois par tour même avec
  // 2 charges" (niveau 17+) via actionSurgeUsedThisTurn, distinct du décompte
  // de charges lui-même.
  if (actionSurge === true) {
    const p = gameState.players[player];
    if (p.classId !== "fighter") {
      return res.status(400).json({ error: "Seul un Guerrier peut utiliser Action Surge." });
    }
    if (!gameState.combat.active) {
      return res.status(400).json({ error: "Action Surge ne peut être déclenchée qu'en combat." });
    }
    if (gameState.combat.actionSurgeUsedThisTurn) {
      return res.status(400).json({ error: "Action Surge déjà utilisée ce tour-ci." });
    }
    if (!p.resources?.actionSurges || p.resources.actionSurges.current <= 0) {
      return res.status(400).json({ error: "Aucune charge d'Action Surge disponible." });
    }
  }

  // Action bonus (phase 21, fondation économie d'action) — emplacement
  // indépendant de l'action principale ci-dessus (peut se combiner avec elle,
  // contrairement au groupe mutuellement exclusif juste au-dessus), résolu
  // AVANT elle dans la même requête. Validé via le registre
  // systems/dnd5e/bonus-actions.js, pas un if(classId===...) dispersé ici.
  // La vérification de disponibilité de l'emplacement (bonusActionUsedThisTurn)
  // est faite plus bas, dans le bloc unifié après castSpell (phase 23) — elle
  // doit désormais aussi tenir compte d'un sort à action bonus.
  let bonusActionDefinition = null;
  if (bonusAction != null) {
    bonusActionDefinition = dnd5eSystem.bonusActions.bonusActionDefinition(bonusAction.id);
    if (!bonusActionDefinition) {
      return res.status(400).json({ error: `Action bonus inconnue : ${bonusAction.id}` });
    }
    if (!bonusActionDefinition.requires(gameState.players[player])) {
      return res.status(400).json({ error: `Prérequis non rempli pour ${bonusActionDefinition.label}.` });
    }
    // Rage (Barbare, phase 24) : ressource vérifiée ici (comme les ressources
    // structurées ci-dessus), le registre bonus-actions.js ne connaît que le
    // prérequis de classe (voir requires ci-dessus).
    if (bonusAction.id === "rage" && (!gameState.players[player].resources?.rage || gameState.players[player].resources.rage.current <= 0)) {
      return res.status(400).json({ error: "Aucun point de Rage disponible." });
    }
    // Inspiration bardique (Barde, phase 24) : cible structurée requise, en
    // plus de la ressource — vérifiée ici plutôt que dans le registre pour
    // rester cohérent avec Apposition des mains (server.js, plus bas), seul
    // autre champ bonus-action à porter un paramètre de ciblage.
    if (bonusAction.id === "bardic-inspiration") {
      const targetPlayer = gameState.players[bonusAction.targetId];
      if (!targetPlayer || !targetPlayer.alive) {
        return res.status(400).json({ error: "Cible invalide pour l'Inspiration bardique." });
      }
      if (!gameState.players[player].resources?.bardicInspiration || gameState.players[player].resources.bardicInspiration.current <= 0) {
        return res.status(400).json({ error: "Aucune Inspiration bardique disponible." });
      }
    }
    // Second Wind (Guerrier, docs/adr/classes/fighter.md chantier 1) — même
    // principe que Rage ci-dessus.
    if (bonusAction.id === "second-wind" && (!gameState.players[player].resources?.secondWind || gameState.players[player].resources.secondWind.current <= 0)) {
      return res.status(400).json({ error: "Second souffle déjà utilisé." });
    }
    // Attaque à l'arme secondaire (Combat à deux armes, docs/adr/classes/
    // fighter.md chantier 5) : cible structurée requise, en plus du
    // prérequis d'équipement déjà vérifié dans le registre — même principe
    // que l'Inspiration bardique ci-dessus (seul autre champ bonus-action à
    // porter un paramètre de ciblage), mais contre un monstre vivant du
    // combat, pas un allié.
    if (bonusAction.id === "offhand-attack") {
      const offhandTarget = gameState.combat.participants.find(
        (p) => p.id === bonusAction.targetId && p.kind === "monster" && p.hp > 0,
      );
      if (!offhandTarget) {
        return res.status(400).json({ error: "Cible invalide pour l'attaque à l'arme secondaire." });
      }
    }
    // Arts martiaux — frappe bonus gratuite (Moine, docs/adr/classes/monk.md
    // point 1, bénéfice 3) : cible requise, même principe que ci-dessus,
    // AUCUN coût en Ki (contrairement à Rafale de coups juste en dessous).
    if (bonusAction.id === "martial-arts-strike") {
      const strikeTarget = gameState.combat.participants.find(
        (p) => p.id === bonusAction.targetId && p.kind === "monster" && p.hp > 0,
      );
      if (!strikeTarget) {
        return res.status(400).json({ error: "Cible invalide pour la frappe à mains nues." });
      }
    }
    // Rafale de coups / Défense patiente / Pas du vent (docs/adr/classes/
    // monk.md chantier 2) — 1 Ki chacune, même principe que la ressource
    // Rage vérifiée plus haut. Rafale de coups porte en plus une cible
    // (comme Arts martiaux ci-dessus, Défense patiente/Pas du vent n'en ont
    // pas besoin — ni attaque, ni ciblage RAW).
    if (["flurry-of-blows", "patient-defense", "step-of-the-wind"].includes(bonusAction.id)) {
      if (!gameState.players[player].resources?.ki || gameState.players[player].resources.ki.current <= 0) {
        return res.status(400).json({ error: `Aucun point de Ki disponible pour ${bonusActionDefinition.label}.` });
      }
    }
    if (bonusAction.id === "flurry-of-blows") {
      const flurryTarget = gameState.combat.participants.find(
        (p) => p.id === bonusAction.targetId && p.kind === "monster" && p.hp > 0,
      );
      if (!flurryTarget) {
        return res.status(400).json({ error: "Cible invalide pour Rafale de coups." });
      }
    }
    // Flexible Casting (Ensorceleur, docs/adr/classes/sorcerer.md chantier 1)
    // — migré depuis POST /create-spell-slot (retirée), même logique de coût
    // exact + sa version symétrique emplacement→points, désormais utilisables
    // en et hors combat (RAW, action bonus).
    if (bonusAction.id === "create-spell-slot") {
      const p = gameState.players[player];
      const table = dnd5eResources.levelEntry("sorcerer", p.level).classSpecific.creatingSpellSlots;
      const entry = table.find((e) => e.spellSlotLevel === bonusAction.slotLevel);
      if (!entry) {
        return res.status(400).json({ error: `Impossible de créer un emplacement de niveau ${bonusAction.slotLevel} à ce niveau de personnage.` });
      }
      if (!p.resources.sorceryPoints || p.resources.sorceryPoints.current < entry.sorceryPointCost) {
        return res.status(400).json({ error: "Réserve de points de sorcellerie insuffisante." });
      }
      if (!p.resources[`spellSlot${bonusAction.slotLevel}`]) {
        return res.status(400).json({ error: `Emplacement de niveau ${bonusAction.slotLevel} inexistant pour ce personnage.` });
      }
    }
    if (bonusAction.id === "convert-spell-slot") {
      const p = gameState.players[player];
      const slot = p.resources[`spellSlot${bonusAction.slotLevel}`];
      if (!slot || slot.current <= 0) {
        return res.status(400).json({ error: `Aucun emplacement de niveau ${bonusAction.slotLevel} disponible à convertir.` });
      }
    }
  }

  // Dépense d'un emplacement de sort (phase 7) — sélection structurée
  // facultative envoyée avec l'action, validée avant tout appel au MJ pour
  // qu'un choix invalide ne consomme jamais de tour ni n'entre dans
  // l'historique. Absent (spellId undefined) = action narrative classique.
  let castSpell = null;
  if (spellId != null) {
    const spell = dnd5eData.get("spells")[spellId];
    if (!spell) return res.status(400).json({ error: `Sort inconnu : ${spellId}` });
    if (ritual === true) {
      // Incantation rituelle (docs/adr/classes/wizard.md chantier 2) —
      // court-circuite entièrement la cascade normale (préparé/connu +
      // emplacement) : aucun emplacement décompté, temps d'incantation
      // allongé (narratif ici, pas de minuteur en jeu). slotLevel ignoré.
      if (!spell.ritual) return res.status(400).json({ error: `${spell.name} n'est pas un sort rituel.` });
      if (!ritualEligible(gameState.players[player], spellId)) {
        return res.status(400).json({ error: `${spell.name} ne peut pas être lancé en rituel par ce personnage.` });
      }
      castSpell = { spell, slotLevel: spell.level, slot: null, ritual: true };
    } else if (atWillSpellsFor(gameState.players[player]).includes(spellId)) {
      // Sort à volonté accordé par une invocation occulte (Occultiste, phase
      // 19, ex. Armure des ombres → Mage Armor) : contourne knownSpells (pas
      // forcément un sort de la liste de la classe — Mage Armor n'est même
      // pas un sort d'Occultiste) et tout emplacement, comme un cantrip.
      castSpell = { spell, slotLevel: spell.level, slot: null };
    } else if (
      // Initié à la magie (Magic Initiate, phase 20) reste castable même pour
      // une classe préparante dont ce sort précis n'a pas été préparé — le
      // sort est ajouté à knownSpells au choix du talent (server.js#POST
      // /level-up) mais jamais à preparedSpells, ce n'est pas un oubli du
      // joueur, c'est une capacité distincte du système de préparation.
      !castableSpellsFor(gameState.players[player]).includes(spellId) &&
      spellId !== gameState.players[player].resources?.magicInitiateCast?.spellId
    ) {
      return res.status(400).json({ error: "Ce sort n'est pas connu ou préparé par ce personnage." });
    } else if (spell.level === 0) {
      // Cantrip (phase 11) : pas d'emplacement à valider ni à consommer.
      castSpell = { spell, slotLevel: 0, slot: null };
    } else if (spellId === gameState.players[player].resources?.magicInitiateCast?.spellId) {
      // Initié à la magie (Magic Initiate, phase 20) : le sort de niveau 1
      // choisi à la sélection du talent est castable une fois sans
      // emplacement, regagné au repos long — même court-circuit que
      // cantrips/arcanums/invocations, ciblant magicInitiateCast.
      const slot = gameState.players[player].resources.magicInitiateCast;
      if (slot.current <= 0) {
        return res.status(400).json({ error: `${spell.name} (Initié à la magie) déjà utilisé — regagné après un repos long.` });
      }
      castSpell = { spell, slotLevel: spell.level, slot };
    } else if (spell.level >= 6) {
      // Arcanum mystique (Occultiste, phase 18) : castable à son propre
      // niveau exact uniquement (pas de surclassement), consomme
      // mysticArcanum{N} plutôt qu'un emplacement de sort classique — branché
      // sur spell.level plutôt que sur classId pour rester générique si une
      // autre classe à arcanum apparaissait un jour.
      if (slotLevel !== spell.level) {
        return res.status(400).json({ error: `${spell.name} (Arcanum mystique) ne se lance qu'à son propre niveau (${spell.level}).` });
      }
      const slot = gameState.players[player].resources?.[`mysticArcanum${spell.level}`];
      if (!slot || slot.current <= 0) {
        return res.status(400).json({ error: `Arcanum mystique de niveau ${spell.level} non disponible.` });
      }
      castSpell = { spell, slotLevel, slot };
    } else if (
      // Spell Mastery (Magicien niveau 18, docs/adr/classes/wizard.md
      // chantier 3) — castable à volonté à son niveau de BASE uniquement
      // (slotLevel === spell.level, un surclassement redevient payant en
      // emplacement RAW, géré par le repli sur la branche générique
      // ci-dessous si cette condition n'est pas remplie). "Tant qu'il est
      // préparé" est déjà garanti : sans ça, la vérification castableSpellsFor
      // plus haut aurait rejeté ce sort avant d'atteindre cette branche.
      gameState.players[player].classId === "wizard" &&
      gameState.players[player].spellMastery &&
      (spellId === gameState.players[player].spellMastery.level1 || spellId === gameState.players[player].spellMastery.level2) &&
      slotLevel === spell.level
    ) {
      castSpell = { spell, slotLevel, slot: null };
    } else if (
      // Sort signature (Magicien niveau 20, docs/adr/classes/wizard.md
      // chantier 4) — castable à son niveau de BASE (3) via le pool de
      // charges signatureSpellUses plutôt qu'un emplacement, tant qu'il en
      // reste. Un surclassement ou des charges épuisées retombent sur la
      // branche générique (emplacement de niveau 3 normal), pas d'erreur ici.
      gameState.players[player].classId === "wizard" &&
      (gameState.players[player].signatureSpells || []).includes(spellId) &&
      slotLevel === 3 &&
      (gameState.players[player].resources?.signatureSpellUses?.current ?? 0) > 0
    ) {
      castSpell = { spell, slotLevel, slot: gameState.players[player].resources.signatureSpellUses };
    } else {
      if (!Number.isInteger(slotLevel) || slotLevel < spell.level || slotLevel > 9) {
        return res.status(400).json({ error: `Niveau d'emplacement invalide pour ${spell.name} (minimum ${spell.level}).` });
      }
      const slot = gameState.players[player].resources?.[`spellSlot${slotLevel}`];
      if (!slot || slot.current <= 0) {
        return res.status(400).json({ error: `Aucun emplacement de niveau ${slotLevel} disponible.` });
      }
      castSpell = { spell, slotLevel, slot };
    }
  }

  // Métamagie (Ensorceleur, docs/adr/classes/sorcerer.md chantier 2) —
  // structurée aux côtés de spellId (modifie un sort lancé, ne le remplace
  // pas), pas dans le groupe mutuellement exclusif structuredFieldsCount.
  // Coût décompté plus bas, symétriquement au décompte d'emplacement déjà
  // fait pour castSpell (avant résolution, jamais conditionné à la réussite).
  let metamagicSpend = null;
  if (metamagic != null) {
    const p = gameState.players[player];
    if (!castSpell) {
      return res.status(400).json({ error: "La Métamagie nécessite de lancer un sort." });
    }
    const def = dnd5eMetamagic.metamagicDefinition(metamagic.id);
    if (!def) {
      return res.status(400).json({ error: `Option de Métamagie inconnue : ${metamagic.id}` });
    }
    if (!(p.knownMetamagic || []).includes(metamagic.id)) {
      return res.status(400).json({ error: `${def.label} n'est pas connue par ce personnage.` });
    }
    const cost = def.cost(castSpell.spell);
    if (!p.resources?.sorceryPoints || p.resources.sorceryPoints.current < cost) {
      return res.status(400).json({ error: "Réserve de points de sorcellerie insuffisante pour cette Métamagie." });
    }
    // Sort accéléré (Quickened Spell) : RAW ne fait sens que sur un sort dont
    // le temps d'incantation normal est 1 action (raccourci en action bonus).
    if (metamagic.id === "quickened-spell" && castSpell.spell.castingTime !== "1 action") {
      return res.status(400).json({ error: `${castSpell.spell.name} n'a pas un temps d'incantation d'1 action — Sort accéléré n'a pas d'effet.` });
    }
    // Sort jumelé (Twinned Spell) : 2e cible désignée par le joueur (pas par
    // le MJ), validée ici comme n'importe quel autre ciblage structuré.
    if (metamagic.id === "twinned-spell") {
      const extraTarget = gameState.combat.participants.find((pt) => pt.id === metamagic.extraTargetId && pt.kind === "monster" && pt.hp > 0);
      if (!extraTarget) {
        return res.status(400).json({ error: "Cible secondaire invalide pour Sort jumelé." });
      }
    }
    metamagicSpend = { def, cost };
  }

  // Restriction de lancer de sort en Forme sauvage (Druide, docs/adr/classes/
  // druid.md volet 6) — RAW aucun sort castable en forme bestiale (hors Beast
  // Spells niveau 18, hors périmètre). La concentration déjà active n'a besoin
  // d'aucun traitement particulier : elle vit sur gameState.players[id],
  // indépendante de la forme — un Druide transformé qui concentrait déjà un
  // sort le garde normalement.
  if (castSpell && gameState.players[player].wildShapeForm) {
    return res.status(400).json({ error: "Impossible de lancer un sort sous Forme sauvage." });
  }

  // Forme sauvage (Druide, docs/adr/classes/druid.md volets 3/5) — validation
  // seule ici (comme les autres sous-actions structurées), résolution après
  // le verrou processing. Fusionné dans POST /action (coûte l'action du tour,
  // RAW) plutôt qu'une route séparée façon /rest : contrairement à
  // /rest/POST /arcane-recovery (strictement hors combat), la Forme sauvage
  // est utilisable en ET hors combat, un seul point d'entrée couvre les deux
  // cas. Convention : monsterId absent/null = reprise de forme humaine (volet
  // 5) — reprendre forme humaine reste RAW gratuit (action bonus normalement,
  // voir bonus-actions.js "wild-shape-revert" pour ce cas-là ; ce champ
  // structuré couvre le cas où le joueur le déclare via son action principale).
  let wildShapeActivation = null;
  if (wildShapeActivate != null) {
    const p = gameState.players[player];
    if (p.classId !== "druid") {
      return res.status(400).json({ error: "Seul un Druide peut utiliser la Forme sauvage." });
    }
    const { monsterId } = wildShapeActivate;
    if (monsterId == null) {
      if (!p.wildShapeForm) {
        return res.status(400).json({ error: "Pas de Forme sauvage active à quitter." });
      }
      wildShapeActivation = { revert: true };
    } else {
      if (p.wildShapeForm) {
        return res.status(400).json({ error: "Reprenez d'abord forme humaine avant de changer de forme." });
      }
      if (!dnd5eWildShape.isValidWildShapeForm(monsterId, p.level)) {
        return res.status(400).json({ error: `Forme non disponible : ${monsterId}` });
      }
      if (!p.resources?.wildShape || p.resources.wildShape.current <= 0) {
        return res.status(400).json({ error: "Aucune charge de Forme sauvage disponible." });
      }
      wildShapeActivation = { monsterId };
    }
  }

  // Économie d'action bonus unifiée (phase 23) — un sort dont castingTime
  // vaut "1 bonus action" (Soin en mot, Faveur divine...) consomme le même
  // emplacement de tour qu'une activité du registre bonusAction (Se
  // cacher...), jamais l'action principale qu'il occupait implicitement
  // jusqu'ici. Calculé ici, après castSpell, pour pouvoir croiser les deux :
  // impossible de les combiner dans la même requête, et impossible d'utiliser
  // l'un si l'autre a déjà pris l'emplacement ce tour.
  // Sort accéléré (Quickened Spell, Ensorceleur, docs/adr/classes/sorcerer.md
  // chantier 2) — même emplacement d'action bonus qu'un sort dont le temps
  // d'incantation est nativement "1 bonus action" (Soin en mot...), voir
  // isBonusActionSpell ci-dessous.
  const castSpellIsBonusAction =
    castSpell != null &&
    (dnd5eSystem.bonusActions.isBonusActionSpell(castSpell.spell) || metamagic?.id === "quickened-spell");
  if (castSpellIsBonusAction && bonusAction != null) {
    return res.status(400).json({
      error: `${castSpell.spell.name} (sort à action bonus) et ${bonusActionDefinition.label} se disputent le même emplacement d'action bonus — impossible de combiner les deux dans la même action.`,
    });
  }
  if ((castSpellIsBonusAction || bonusAction != null) && gameState.combat.bonusActionUsedThisTurn) {
    return res.status(400).json({ error: "Emplacement d'action bonus déjà utilisé ce tour." });
  }

  // Châtiment Divin (Paladin, phase 13) — dépense d'un emplacement de sort
  // décidée sur une attaque à l'arme, pas un sort. Contrairement à castSpell,
  // le décompte n'a lieu qu'après résolution du coup (voir resolvePlayerAttack)
  // : rater son attaque ne doit jamais consommer l'emplacement annoncé.
  if (smiteSlotLevel != null) {
    if (gameState.players[player].classId !== "paladin") {
      return res.status(400).json({ error: "Seul un Paladin peut utiliser le Châtiment Divin." });
    }
    if (!Number.isInteger(smiteSlotLevel) || smiteSlotLevel < 1 || smiteSlotLevel > 5) {
      return res.status(400).json({ error: "Niveau d'emplacement invalide pour le Châtiment Divin (1 à 5)." });
    }
    const smiteSlot = gameState.players[player].resources?.[`spellSlot${smiteSlotLevel}`];
    if (!smiteSlot || smiteSlot.current <= 0) {
      return res.status(400).json({ error: `Aucun emplacement de niveau ${smiteSlotLevel} disponible pour le Châtiment Divin.` });
    }
  }

  // Apposition des mains (Paladin, phase 14) — validation seule ici (comme
  // castSpell/smiteSlotLevel ci-dessus) ; le soin n'est appliqué qu'après le
  // verrou processing, pour qu'une requête rejetée en 429 ne mute jamais l'état.
  let layOnHandsSpend = null;
  if (layOnHands != null) {
    if (gameState.players[player].classId !== "paladin") {
      return res.status(400).json({ error: "Seul un Paladin peut utiliser l'Apposition des mains." });
    }
    const { targetId, amount } = layOnHands;
    const target = gameState.players[targetId];
    if (!target || !target.alive) {
      return res.status(400).json({ error: "Cible invalide pour l'Apposition des mains." });
    }
    if (!Number.isInteger(amount) || amount <= 0) {
      return res.status(400).json({ error: "Montant invalide pour l'Apposition des mains." });
    }
    const pool = gameState.players[player].resources?.layOnHands;
    if (!pool || pool.current < amount) {
      return res.status(400).json({ error: "Réserve d'Apposition des mains insuffisante." });
    }
    layOnHandsSpend = { pool, target, amount };
  }

  // Conduit Divin (Clerc, phase 14) — validation seule ici, décompte après le
  // verrou processing. Effet de jeu réel (Renvoi des morts-vivants) laissé à
  // la phase 16 (fondation des conditions de combat), pas un oubli.
  // Depuis docs/adr/classes/cleric.md point 3 : channelDivinity est un objet
  // à effet choisi ({ effect: "turn-undead" } | { effect: "preserve-life",
  // targets: [{id, amount}] }), plus un simple booléen — Préserver la vie
  // (sous-classe Vie) partage la même ressource de charges.
  let channelDivinitySpend = null;
  let preserveLifeSpend = null;
  if (channelDivinity != null) {
    if (gameState.players[player].classId !== "cleric") {
      return res.status(400).json({ error: "Seul un Clerc peut invoquer son Conduit Divin." });
    }
    const pool = gameState.players[player].resources?.channelDivinity;
    if (!pool || pool.current <= 0) {
      return res.status(400).json({ error: "Aucune charge de Conduit Divin disponible." });
    }
    if (!["turn-undead", "preserve-life"].includes(channelDivinity.effect)) {
      return res.status(400).json({ error: `Effet de Conduit Divin inconnu : ${channelDivinity.effect}` });
    }
    if (channelDivinity.effect === "preserve-life") {
      if (gameState.players[player].subclass !== "life") {
        return res.status(400).json({ error: "Préserver la vie est réservé au Clerc de la sous-classe Vie." });
      }
      const targets = channelDivinity.targets;
      if (!Array.isArray(targets) || targets.length === 0) {
        return res.status(400).json({ error: "Préserver la vie requiert au moins une cible." });
      }
      const budget = 5 * gameState.players[player].level;
      let total = 0;
      const resolvedTargets = [];
      for (const { id: targetId, amount } of targets) {
        const target = gameState.players[targetId];
        if (!target || !target.alive) {
          return res.status(400).json({ error: `Cible invalide pour Préserver la vie : ${targetId}` });
        }
        if (!Number.isInteger(amount) || amount <= 0) {
          return res.status(400).json({ error: `Montant de soin invalide pour ${target.name}.` });
        }
        const cap = Math.max(0, Math.floor(target.maxHp / 2) - target.hp);
        if (amount > cap) {
          return res.status(400).json({ error: `${target.name} ne peut pas recevoir plus de ${cap} PV via Préserver la vie (plafond : moitié des PV max).` });
        }
        total += amount;
        resolvedTargets.push({ target, amount });
      }
      if (total > budget) {
        return res.status(400).json({ error: `Préserver la vie : ${total} PV répartis dépassent le budget disponible (${budget}).` });
      }
      preserveLifeSpend = { targets: resolvedTargets, total };
    }
    channelDivinitySpend = { pool, effect: channelDivinity.effect };
  }

  if (processing) {
    return res.status(429).json({ error: "Le MJ écrit déjà…" });
  }

  if (castSpell?.slot) castSpell.slot.current -= 1;
  if (metamagicSpend) gameState.players[player].resources.sorceryPoints.current -= metamagicSpend.cost;

  let wildShapeResult = null;
  if (wildShapeActivation) {
    const p = gameState.players[player];
    if (wildShapeActivation.revert) {
      const participant = gameState.combat.participants.find((pt) => pt.id === player);
      revertWildShape(p, participant);
      wildShapeResult = { reverted: true };
    } else {
      activateWildShape(p, wildShapeActivation.monsterId);
      wildShapeResult = { name: dnd5eData.get("monsters")[wildShapeActivation.monsterId]?.name };
    }
  }
  // Économie d'action bonus (phase 23) — indépendant du décompte
  // d'emplacement de sort ci-dessus : un sort à action bonus lancé sans
  // emplacement (à volonté via une invocation occulte, castSpell.slot ===
  // null) consomme quand même l'emplacement de tour, castingTime ne dépend
  // pas de la présence d'un emplacement à décrémenter.
  if (castSpellIsBonusAction) gameState.combat.bonusActionUsedThisTurn = true;

  let layOnHandsResult = null;
  if (layOnHandsSpend) {
    layOnHandsSpend.pool.current -= layOnHandsSpend.amount;
    applyHeal(layOnHandsSpend.target, layOnHandsSpend.amount);
    layOnHandsResult = {
      targetName: layOnHandsSpend.target.name,
      amount: layOnHandsSpend.amount,
      current: layOnHandsSpend.pool.current,
      max: layOnHandsSpend.pool.max,
    };
  }

  let channelDivinityResult = null;
  let turnUndeadNarration = "";
  let preserveLifeResult = null;
  if (channelDivinitySpend) {
    channelDivinitySpend.pool.current -= 1;
    channelDivinityResult = { current: channelDivinitySpend.pool.current, max: channelDivinitySpend.pool.max, effect: channelDivinitySpend.effect };
    if (channelDivinitySpend.effect === "turn-undead") {
      // Renvoi des morts-vivants (phase 16) : résolu en code dès l'invocation,
      // jamais par le MJ — voir gm.js#resolveTurnUndead. Chaîne vide si aucun
      // mort-vivant n'est présent dans le combat en cours.
      turnUndeadNarration = resolveTurnUndead(gameState.players[player]);
    } else if (channelDivinitySpend.effect === "preserve-life") {
      // Préserver la vie (Clerc Vie, docs/adr/classes/cleric.md point 3) —
      // répartition déjà validée (budget total + plafond par cible) avant le
      // verrou processing, applyHeal réutilisé tel quel (Apposition des
      // mains/soins de sort).
      for (const { target, amount } of preserveLifeSpend.targets) {
        applyHeal(target, amount);
      }
      preserveLifeResult = { targets: preserveLifeSpend.targets, total: preserveLifeSpend.total };
    }
  }

  // Action bonus (phases 21/24) — résolue déterministiquement avant l'action
  // principale, comme les autres mécaniques ci-dessus.
  let bonusActionNarration = "";
  if (bonusAction != null) {
    gameState.combat.bonusActionUsedThisTurn = true;
    if (bonusAction.id === "hide") {
      bonusActionNarration = resolveHideBonusAction(gameState.players[player]);
    } else if (bonusAction.id === "rage") {
      gameState.players[player].resources.rage.current -= 1;
      bonusActionNarration = resolveRageBonusAction(gameState.players[player]);
    } else if (bonusAction.id === "bardic-inspiration") {
      gameState.players[player].resources.bardicInspiration.current -= 1;
      bonusActionNarration = resolveBardicInspirationBonusAction(gameState.players[player], gameState.players[bonusAction.targetId]);
    } else if (bonusAction.id === "second-wind") {
      gameState.players[player].resources.secondWind.current -= 1;
      bonusActionNarration = resolveSecondWindBonusAction(gameState.players[player]);
    } else if (bonusAction.id === "offhand-attack") {
      bonusActionNarration = resolveOffhandAttackBonusAction(gameState.players[player], bonusAction.targetId);
    } else if (bonusAction.id === "martial-arts-strike") {
      bonusActionNarration = resolveMartialArtsStrikeBonusAction(gameState.players[player], bonusAction.targetId, 1);
    } else if (bonusAction.id === "flurry-of-blows") {
      gameState.players[player].resources.ki.current -= 1;
      bonusActionNarration = resolveMartialArtsStrikeBonusAction(gameState.players[player], bonusAction.targetId, 2);
    } else if (bonusAction.id === "patient-defense") {
      gameState.players[player].resources.ki.current -= 1;
      bonusActionNarration = resolvePatientDefenseBonusAction(gameState.players[player]);
    } else if (bonusAction.id === "step-of-the-wind") {
      gameState.players[player].resources.ki.current -= 1;
      bonusActionNarration = resolveStepOfTheWindBonusAction(gameState.players[player]);
    } else if (bonusAction.id === "wild-shape-revert") {
      // Gratuit (aucune ressource décomptée), voir bonus-actions.js.
      const p = gameState.players[player];
      const participant = gameState.combat.participants.find((pt) => pt.id === player);
      revertWildShape(p, participant);
      bonusActionNarration = `\n\n🐾 ${p.name} reprend forme humaine.`;
    } else if (bonusAction.id === "create-spell-slot") {
      const p = gameState.players[player];
      const table = dnd5eResources.levelEntry("sorcerer", p.level).classSpecific.creatingSpellSlots;
      const entry = table.find((e) => e.spellSlotLevel === bonusAction.slotLevel);
      p.resources.sorceryPoints.current -= entry.sorceryPointCost;
      // RAW : pas de plafond au maximum normal — un emplacement créé ainsi
      // peut dépasser slot.max, il disparaît de toute façon au prochain
      // repos long (/rest écrase déjà current = max sans condition).
      p.resources[`spellSlot${bonusAction.slotLevel}`].current += 1;
      bonusActionNarration = `\n\n✨ ${p.name} façonne un emplacement de sort de niveau ${bonusAction.slotLevel} (${entry.sorceryPointCost} points de Sorcellerie dépensés).`;
    } else if (bonusAction.id === "convert-spell-slot") {
      const p = gameState.players[player];
      p.resources[`spellSlot${bonusAction.slotLevel}`].current -= 1;
      // Symétrie assumée avec create-spell-slot : pas de plafond au maximum
      // normal de sorceryPoints non plus (écart RAW documenté, voir
      // docs/adr/classes/sorcerer.md chantier 1).
      p.resources.sorceryPoints.current += bonusAction.slotLevel;
      bonusActionNarration = `\n\n✨ ${p.name} dissout un emplacement de sort de niveau ${bonusAction.slotLevel} en ${bonusAction.slotLevel} points de Sorcellerie.`;
    }
  }

  // Attaque téméraire (Barbare, docs/adr/classes/barbarian.md point 2) — pose
  // l'effet "avantage aux attaquants contre lui" dès la déclaration (pas
  // seulement en cas de coup réussi, RAW), jusqu'à son prochain tour
  // (roundsRemaining: 2, même convention que Frappe étourdissante, phase 24).
  if (recklessAttack === true && gameState.combat.active) {
    const recklessParticipant = gameState.combat.participants.find((pt) => pt.id === player);
    if (recklessParticipant) {
      recklessParticipant.activeEffects = recklessParticipant.activeEffects || [];
      recklessParticipant.activeEffects.push({
        id: "reckless",
        label: "Attaque téméraire",
        source: player,
        roundsRemaining: 2,
        mods: { advantageForAttackersAgainst: true },
      });
    }
  }

  // Contre-chant (Barde, docs/adr/classes/bard.md chantier F) — pose l'effet
  // sur tous les participants joueurs vivants du combat (allié à portée,
  // simplifié : pas de suivi de distance dans ce moteur, voir Béni pour le
  // même écart assumé), y compris le Barde lui-même (RAW : "any friendly
  // creature"). roundsRemaining: 2 = jusqu'à la fin de son prochain tour,
  // même convention que Frappe étourdissante/Attaque téméraire.
  let countercharmNarration = "";
  if (countercharm === true) {
    const alliesAffected = [];
    for (const pt of gameState.combat.participants) {
      if (pt.kind !== "player" || pt.hp <= 0) continue;
      pt.activeEffects = pt.activeEffects || [];
      pt.activeEffects.push({
        id: "countercharm",
        label: "Contre-chant",
        source: player,
        roundsRemaining: 2,
        mods: { advantageOnSavingThrows: true },
      });
      alliesAffected.push(gameState.players[pt.id]?.name || pt.name);
    }
    countercharmNarration = `\n\n🎶 ${gameState.players[player].name} entame un Contre-chant — avantage aux jets de sauvegarde pour ${alliesAffected.join(", ")} jusqu'à la fin de son prochain tour.`;
  }

  // Action Surge (Guerrier, docs/adr/classes/fighter.md chantier 2) —
  // décompte la charge et pose les deux flags consultés aux points d'appel
  // d'advanceTurn() (server.js, POST /action et POST /roll) : actionSurgeActive
  // fait sauter le prochain avancement de tour, actionSurgeUsedThisTurn
  // empêche une 2ᵉ déclaration le même tour même avec des charges restantes.
  let actionSurgeNarration = "";
  if (actionSurge === true) {
    gameState.players[player].resources.actionSurges.current -= 1;
    gameState.combat.actionSurgeUsedThisTurn = true;
    gameState.combat.actionSurgeActive = true;
    actionSurgeNarration = `\n\n⚡ ${gameState.players[player].name} invoque Action Surge — une action complète supplémentaire ce tour-ci.`;
  }

  // Toucher purificateur — décompte la charge, retire l'effet désigné de
  // TOUTES les cibles qui le portent depuis la même source (met fin au sort
  // dans son ensemble, pas seulement sur la cible touchée — RAW, "end one
  // spell"), puis rompt la concentration du lanceur d'origine si cet effet
  // en faisait partie (game-state.js#breakConcentration, déjà existant).
  let cleansingTouchNarration = "";
  if (cleansingTouchSpend) {
    gameState.players[player].resources.cleansingTouch.current -= 1;
    const { targetParticipant, effect } = cleansingTouchSpend;
    const sourcePlayer = gameState.players[effect.source];
    for (const pt of gameState.combat.participants) {
      pt.activeEffects = (pt.activeEffects || []).filter((e) => !(e.id === effect.id && e.source === effect.source));
    }
    if (sourcePlayer?.concentration?.effectRefs?.some((ref) => ref.effectId === effect.id)) {
      breakConcentration(sourcePlayer);
    }
    cleansingTouchNarration = `\n\n✨ ${gameState.players[player].name} dissipe "${effect.label || effect.id}" sur ${targetParticipant.name} (Toucher purificateur).`;
  }

  // Conscience aiguë — décompte seul, aucune narration mécanique déterministe
  // (contrairement aux autres champs structurés ci-dessus) : la réponse est
  // entièrement déléguée au MJ IA via l'invite dédiée ajoutée à actionText
  // plus bas, pas de résultat vérifié en code à annoncer ici.
  if (primevalAwarenessSpend) {
    primevalAwarenessSpend.slot.current -= 1;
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
    const combatActiveBefore = gameState.combat.active;

    let actionText = text;
    if (castSpell) {
      actionText += castSpell.ritual
        ? `\n[Sort lancé en rituel : ${castSpell.spell.name} — temps d'incantation allongé, aucun emplacement dépensé]`
        : `\n[Sort lancé : ${castSpell.spell.name}, emplacement de niveau ${castSpell.slotLevel}]`;
    }
    if (layOnHandsResult) {
      actionText += `\n[Apposition des mains : ${layOnHandsResult.amount} PV déjà appliqués mécaniquement sur ${layOnHandsResult.targetName} — ne retague pas de PV pour cette action, le soin est déjà résolu.]`;
    }
    if (channelDivinityResult?.effect === "turn-undead") {
      actionText += turnUndeadNarration
        ? `\n[Conduit Divin invoqué — Renvoi des morts-vivants déjà résolu mécaniquement contre les morts-vivants présents, ne le retague pas.]`
        : `\n[Conduit Divin invoqué — charge décomptée, aucun effet de jeu supplémentaire à narrer mécaniquement pour l'instant.]`;
    } else if (channelDivinityResult?.effect === "preserve-life") {
      actionText += `\n[Conduit Divin — Préserver la vie invoqué : PV déjà restaurés mécaniquement sur les cibles désignées, ne retague pas de PV pour cette action.]`;
    }
    if (bonusActionNarration) {
      actionText += `\n[Action bonus "${bonusActionDefinition.label}" déjà résolue mécaniquement — ne retague pas de jet correspondant pour cette action.]`;
    }
    if (wildShapeResult) {
      actionText += wildShapeResult.reverted
        ? `\n[Reprend forme humaine — déjà résolu mécaniquement, ne retague pas de PV/CA.]`
        : `\n[Forme sauvage activée : ${wildShapeResult.name} — déjà résolu mécaniquement, ne retague pas de PV/CA.]`;
    }
    if (countercharmNarration) {
      actionText += `\n[Contre-chant entamé — avantage aux jets de sauvegarde des alliés déjà résolu mécaniquement, ne retague pas d'effet correspondant.]`;
    }
    if (actionSurgeNarration) {
      actionText += `\n[Action Surge déclenché — décompte de charge déjà résolu mécaniquement ; le tour ne passera pas au participant suivant après cette action, une action complète supplémentaire suit immédiatement.]`;
    }
    if (cleansingTouchNarration) {
      actionText += `\n[Toucher purificateur invoqué — dissipation déjà résolue mécaniquement, ne retague pas d'effet correspondant.]`;
    }
    if (primevalAwarenessSpend) {
      actionText += `\n[Conscience aiguë invoquée (emplacement de niveau ${primevalAwarenessSpend.slotLevel} déjà décompté mécaniquement) — réponds UNIQUEMENT sur la PRÉSENCE ou l'ABSENCE de créatures aberrantes/célestes/dragons/élémentaires/fées/fiélonnes/mortes-vivantes dans les environs, jamais leur position ni leur nombre exact, en t'appuyant sur le contexte du scénario ci-dessus — une interprétation narrative cohérente, pas un résultat mécaniquement vérifié.]`;
    }

    let narration = await askGM(
      actionText,
      gameState.players[player],
      null,
      castSpell,
      smiteSlotLevel ?? null,
      stunningStrike === true,
      recklessAttack === true,
      metamagic,
      hurlThroughHell === true,
    );
    broadcastDevLog(`Tour de ${gameState.players[player].name}`);
    if (metamagicSpend && !metamagicSpend.def.wired) {
      // Careful/Distant/Subtle Spell : décompte du coût déjà résolu ci-dessus
      // (pool de points de sorcellerie), aucun effet mécanique tant que la
      // brique sous-jacente (ciblage allié/portée/composants) n'existe pas —
      // documenté explicitement dans la narration plutôt que de faire
      // semblant, voir docs/adr/classes/sorcerer.md chantier 2.
      narration += `\n\n✨ ${gameState.players[player].name} tisse "${metamagicSpend.def.label}" (${metamagicSpend.cost} points de Sorcellerie) — effet purement narratif, aucune mécanique supplémentaire dans ce moteur.`;
    }
    if (layOnHandsResult) {
      narration += `\n\n✋ ${gameState.players[player].name} pose les mains sur ${layOnHandsResult.targetName} — ${layOnHandsResult.amount} PV restaurés (Apposition des mains : ${layOnHandsResult.current}/${layOnHandsResult.max} restants).`;
    }
    if (channelDivinityResult?.effect === "turn-undead") {
      narration += `\n\n✨ ${gameState.players[player].name} invoque son Conduit Divin (${channelDivinityResult.current}/${channelDivinityResult.max} charges restantes).${turnUndeadNarration}`;
    } else if (channelDivinityResult?.effect === "preserve-life" && preserveLifeResult) {
      const detail = preserveLifeResult.targets.map(({ target, amount }) => `${target.name} +${amount} PV (${target.hp}/${target.maxHp})`).join(", ");
      narration += `\n\n✨ ${gameState.players[player].name} invoque Préserver la vie (${channelDivinityResult.current}/${channelDivinityResult.max} charges restantes) — ${preserveLifeResult.total} PV répartis : ${detail}.`;
    }
    if (bonusActionNarration) {
      narration += bonusActionNarration;
    }
    if (wildShapeResult) {
      narration += wildShapeResult.reverted
        ? `\n\n🐾 ${gameState.players[player].name} reprend forme humaine.`
        : `\n\n🐾 ${gameState.players[player].name} se transforme en ${wildShapeResult.name} !`;
    }
    if (countercharmNarration) {
      narration += countercharmNarration;
    }
    if (actionSurgeNarration) {
      narration += actionSurgeNarration;
    }
    if (cleansingTouchNarration) {
      narration += cleansingTouchNarration;
    }
    // Jet de compétence (phase 5) : le vrai jet est déjà résolu dans askGM
    // (rules-engine), ce d20 est purement cosmétique côté client (bouton de
    // dé), voir docs/adr/creations-et-niveaux/05-phase-5-moteur-jets-competence.md.
    if (gameState.lastSkillCheckRoll) {
      const { player: skillPlayer, value } = gameState.lastSkillCheckRoll;
      gameState.lastSkillCheckRoll = null;
      broadcast({ type: "dice_roll", player: skillPlayer, die: "d20", value });
    }
    broadcast({
      type: "gm_message",
      text: stripTags(narration),
      timestamp: Date.now(),
    });
    broadcast({ type: "hp_update", players: sanitizePlayersForBroadcast(gameState.players) });
    broadcastPendingShopOpen();
    broadcastPendingCombatLoot();
    syncScenarioProgress();

    if (gameState.pendingRollFor) {
      broadcast({ type: "roll_requested", player: gameState.pendingRollFor.player });
    }
    // Sans effet pour le système léger (gameState.campaignId reste null).
    if (gameState.campaignId && checkLevelUp(player)) {
      broadcast({ type: "level_up_available", player, ...gameState.pendingLevelUp[player] });
    }
    // Action gratuite (dnd5e) : le MJ a tagué [TOUR LIBRE] — le joueur a
    // seulement posé une question/observation, son tour continue.
    const freeAction = gameState.freeAction;
    gameState.freeAction = false;
    // Combat (dnd5e) : si cette action vient de déclencher [COMBAT DEBUT:...],
    // l'ordre démarre à l'index 0 sans qu'on avance ; si le combat était déjà
    // en cours, le tour du joueur qui vient d'agir est terminé, on avance —
    // sauf si le MJ attend justement un jet de ce joueur (le tour n'est pas
    // fini tant que /roll n'a pas renvoyé le résultat, qui se charge alors de
    // l'avancement lui-même) ou si son action était une action gratuite.
    if (gameState.combat.active) {
      broadcast({ type: "combat_update", combat: gameState.combat });
      // Action Surge (Guerrier, docs/adr/classes/fighter.md chantier 2) —
      // une action complète supplémentaire sur le MÊME tour : au point où le
      // tour aurait normalement avancé, on consomme le flag et on saute
      // l'avancement UNE FOIS plutôt que d'avancer (voir POST /action, champ
      // actionSurge, pour la pose du flag). Le joueur soumet alors une
      // nouvelle POST /action qui, elle, avance normalement.
      if (combatActiveBefore && !gameState.pendingRollFor && !freeAction) {
        if (gameState.combat.actionSurgeActive) {
          gameState.combat.actionSurgeActive = false;
        } else {
          advanceTurn();
          broadcast({ type: "combat_update", combat: gameState.combat });
          await runMonsterTurnsIfNeeded();
        }
      }
    }
    if (gameState.finished) {
      broadcast({ type: "game_over", message: resolveGameOverMessage() });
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
  // Blocage hors-tour (dnd5e uniquement), même principe que /action.
  if (gameState.combat.active && gameState.combat.order[gameState.combat.currentIndex] !== player) {
    return res.status(400).json({ error: "Ce n'est pas votre tour de combat." });
  }

  broadcast({ type: "dice_roll", player, die, value });

  const pending = gameState.pendingRollFor;

  // Jet de sauvegarde contre la mort (dnd5e, joueur inconscient à 0 PV) —
  // résolu entièrement en code (game-state.js#resolveDeathSave), jamais par
  // le MJ IA, contrairement à la branche "jet narratif" ci-dessous. Réutilise
  // le même bouton d20 côté client, distingué via pending.deathSave.
  if (
    pending &&
    pending.player === player &&
    pending.deathSave &&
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
      const result = resolveDeathSave(player, value);
      if (result) {
        broadcast({
          type: "gm_message",
          text: buildDeathSaveNarration(gameState.players[player], value, result),
          timestamp: Date.now(),
        });
        broadcast({ type: "hp_update", players: sanitizePlayersForBroadcast(gameState.players) });
        persistDeathState(player);
      }
      if (gameState.combat.active) {
        broadcast({ type: "combat_update", combat: gameState.combat });
        advanceTurn();
        broadcast({ type: "combat_update", combat: gameState.combat });
        await runMonsterTurnsIfNeeded();
      }
    } catch (err) {
      console.error("[COMBAT] erreur jet de sauvegarde :", err);
      broadcast({ type: "error", message: "Le Maître du Jeu s'emmêle dans le destin d'un héros à l'agonie…" });
    } finally {
      processing = false;
      broadcast({ type: "gm_thinking", thinking: false });
    }
    return;
  }

  // Si un d20 "narratif" est requis pour ce joueur et que c'est lui qui le
  // lance, on rejoue le MJ avec le résultat du dé sans nouvelle action textuelle.
  if (
    pending &&
    pending.player === player &&
    !pending.deathSave &&
    die.toLowerCase() === "d20" &&
    !processing &&
    gameState.started &&
    !gameState.finished
  ) {
    gameState.pendingRollFor = null;
    processing = true;
    broadcast({ type: "gm_thinking", thinking: true });
    res.json({ ok: true });
    const combatActiveBefore = gameState.combat.active;

    try {
      const narration = await askGM(
        "(jet de dé en réponse à la demande du MJ)",
        gameState.players[player],
        { die, value },
      );
      broadcastDevLog(`Tour de ${gameState.players[player].name} (jet de dé)`);
      if (gameState.lastSkillCheckRoll) {
        const { player: skillPlayer, value: cosmeticValue } = gameState.lastSkillCheckRoll;
        gameState.lastSkillCheckRoll = null;
        broadcast({ type: "dice_roll", player: skillPlayer, die: "d20", value: cosmeticValue });
      }
      broadcast({
        type: "gm_message",
        text: stripTags(narration),
        timestamp: Date.now(),
      });
      broadcast({ type: "hp_update", players: sanitizePlayersForBroadcast(gameState.players) });
      broadcastPendingShopOpen();
      broadcastPendingCombatLoot();
      syncScenarioProgress();
      if (gameState.pendingRollFor) {
        broadcast({ type: "roll_requested", player: gameState.pendingRollFor.player });
      }
      // Sans effet pour le système léger (gameState.campaignId reste null).
      if (gameState.campaignId && checkLevelUp(player)) {
        broadcast({ type: "level_up_available", player, ...gameState.pendingLevelUp[player] });
      }
      const freeAction = gameState.freeAction;
      gameState.freeAction = false;
      if (gameState.combat.active) {
        broadcast({ type: "combat_update", combat: gameState.combat });
        // Action Surge — même garde qu'au-dessus (POST /action) : ce bloc
        // conclut la résolution d'un tour déclenché par une action requérant
        // un jet de dé, potentiellement le même tour qu'une Action Surge
        // déclarée avant que le jet ne soit demandé.
        if (combatActiveBefore && !gameState.pendingRollFor && !freeAction) {
          if (gameState.combat.actionSurgeActive) {
            gameState.combat.actionSurgeActive = false;
          } else {
            advanceTurn();
            broadcast({ type: "combat_update", combat: gameState.combat });
            await runMonsterTurnsIfNeeded();
          }
        }
      }
      if (gameState.finished) {
        broadcast({ type: "game_over", message: resolveGameOverMessage() });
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

// --- Repos (dnd5e uniquement — voir garde systemId ci-dessous) ---------------
// Résolution purement mécanique, jamais soumise au MJ IA (voir
// docs/adr/systemes_jeu_multiples/09-phase-9-repos.md) — même philosophie que
// resolveDeathSave/buildDeathSaveNarration : un fait déjà établi, pas de
// génération. shortRestsRemaining vit sur gameState (voir freshState), pas
// sur chaque joueur.
// Body: { player, type: "short"|"long" }
app.post("/rest", (req, res) => {
  // Fonctionnalité exclusive au système dnd5e — le système léger n'a ni
  // ressources de classe ni emplacements de sorts, un repos n'y a aucun sens.
  // Vérifié en tout premier, avant même la validation du joueur.
  if (gameState.systemId !== "dnd5e") {
    return res.status(400).json({ error: "Le repos n'existe qu'en système dnd5e." });
  }
  const { player, type } = req.body || {};
  if (!player || !gameState.players[player]) {
    return res.status(400).json({ error: "Paramètres invalides" });
  }
  if (!["short", "long"].includes(type)) {
    return res.status(400).json({ error: "Type de repos invalide (attendu : short|long)." });
  }
  if (gameState.combat.active) {
    return res.status(400).json({ error: "Impossible de se reposer en plein combat." });
  }
  if (type === "short" && gameState.shortRestsRemaining <= 0) {
    return res.status(400).json({ error: "Plus de repos courts disponibles avant un repos long." });
  }
  if (processing) {
    return res.status(429).json({ error: "Le MJ écrit déjà…" });
  }

  const livingPlayers = Object.values(gameState.players).filter((p) => p.alive);
  let text;

  if (type === "short") {
    gameState.shortRestsRemaining -= 1;
    // Repos du chant (Song of Rest, Barde, docs/adr/classes/bard.md chantier
    // A) — dé de soin supplémentaire pour tout allié qui récupère au moins 1
    // PV via des dés de vie pendant ce repos. Ce moteur ne modélise pas de
    // choix individuel de dés de vie : le soin automatique ci-dessous EST le
    // mécanisme de dé de vie de ce jeu, donc "a dépensé un dé de vie" se
    // traduit par "n'était pas déjà à PV max" (sinon le soin de base est un
    // no-op). RAW s'applique au groupe entier, le Barde y compris.
    const bard = livingPlayers.find((p) => p.classId === "bard");
    const songOfRestDie = bard
      ? dnd5eResources.levelEntry("bard", bard.level).classSpecific.songOfRestDie
      : 0;
    for (const p of livingPlayers) {
      const hpBeforeRest = p.hp;
      p.hp = Math.min(p.maxHp, p.hp + Math.ceil(p.maxHp / 2));
      if (songOfRestDie > 0 && p.hp > hpBeforeRest) {
        p.hp = Math.min(p.maxHp, p.hp + dnd5eRules.rollDice(`1d${songOfRestDie}`));
      }
      if (p.hp > 0 && (p.dying || p.stable)) clearDeathSaveState(p);
      // Rage implacable (Barbare, docs/adr/classes/barbarian.md point 4) —
      // DD remise à 10 après un repos court OU long (RAW), sans effet pour
      // les autres classes.
      p.relentlessRageUsesSinceRest = 0;
      // restoredBy n'existe QUE dans la sérialisation broadcast (phase 8) —
      // jamais sur l'objet resources en mémoire, il faut le redériver ici.
      const defsByKey = Object.fromEntries(
        dnd5eResources.resourceDefinitionsForClass(p.classId, p.feats).map((d) => [d.key, d]),
      );
      for (const [key, r] of Object.entries(p.resources || {})) {
        if (defsByKey[key]?.restoredBy === "short") r.current = r.max;
      }
      // Sorcerous Restoration (Ensorceleur niveau 20, docs/adr/classes/
      // sorcerer.md chantier 3) — +4 points de Sorcellerie fixes au repos
      // court, RÉSERVÉ au niveau 20 (sorceryPoints est repassé à
      // restoredBy: "long", donc pas déjà couvert par la boucle générique
      // ci-dessus pour les autres niveaux — RAW strict, décision actée avec
      // Nathan après que la house rule précédente rendait cette feature
      // structurellement invisible).
      if (p.classId === "sorcerer" && p.level >= 20 && p.resources?.sorceryPoints) {
        const pool = p.resources.sorceryPoints;
        pool.current = Math.min(pool.max, pool.current + 4);
      }
    }
    text = "🏕️ Le groupe prend un repos court.";
  } else {
    gameState.shortRestsRemaining = 2;
    const fedPlayerIds = [];
    for (const p of livingPlayers) {
      const ration = (p.inventory || []).find((inst) => inst.itemId === "rations-1-day");
      if (ration) {
        if (ration.quantity > 1) ration.quantity -= 1;
        else removeInventoryInstance(p, ration.instanceId);
        fedPlayerIds.push(p.id);
      }
      const fed = !!ration;

      p.hp = fed ? p.maxHp : Math.min(p.maxHp, p.hp + Math.ceil(p.maxHp / 2));
      if (p.hp > 0 && (p.dying || p.stable)) clearDeathSaveState(p);
      // Rage implacable (Barbare, docs/adr/classes/barbarian.md point 4).
      p.relentlessRageUsesSinceRest = 0;

      for (const [key, r] of Object.entries(p.resources || {})) {
        if (key.startsWith("spellSlot")) {
          r.current = fed ? r.max : Math.min(r.max, r.current + Math.ceil(r.max / 2));
        } else {
          r.current = r.max; // ressources de classe : toujours intégral, vivres ou pas
        }
      }
    }
    for (const id of fedPlayerIds) {
      sendToPlayer(id, { type: "inventory_update", inventory: gameState.players[id].inventory });
    }
    text = fedPlayerIds.length > 0
      ? `🌙 Le groupe prend un repos long. (${fedPlayerIds.length} ration(s) consommée(s))`
      : "🌙 Le groupe prend un repos long.";
  }

  broadcast({ type: "gm_message", text, timestamp: Date.now() });
  broadcast({
    type: "hp_update",
    players: sanitizePlayersForBroadcast(gameState.players),
    shortRestsRemaining: gameState.shortRestsRemaining,
  });
  res.json({ ok: true, shortRestsRemaining: gameState.shortRestsRemaining });
});

// Sorts préparés (Clerc/Druide/Paladin/Magicien, docs/adr/classes/wizard.md
// chantier 1) — remplace intégralement player.preparedSpells (pas un ajout
// incrémental, RAW : on repart d'une liste fraîche à chaque préparation).
// Pour le Magicien, la sélection doit être un sous-ensemble du grimoire
// (player.knownSpells) ; pour Clerc/Druide/Paladin, un sous-ensemble de toute
// la liste de sorts de la classe accessible au niveau du personnage (ils
// n'ont pas de grimoire). Calquée sur /rest (hors tour de combat). Body:
// { player, spellIds }.
app.post("/prepare-spells", (req, res) => {
  if (gameState.systemId !== "dnd5e") {
    return res.status(400).json({ error: "Fonctionnalité réservée au système dnd5e." });
  }
  const { player, spellIds } = req.body || {};
  if (!player || !gameState.players[player]) {
    return res.status(400).json({ error: "Paramètres invalides" });
  }
  const p = gameState.players[player];
  if (!PREPARED_SPELLS_CLASSES.has(p.classId)) {
    return res.status(400).json({ error: "Cette classe ne prépare pas de sorts." });
  }
  if (gameState.combat.active) {
    return res.status(400).json({ error: "Impossible de préparer des sorts en plein combat." });
  }
  if (processing) {
    return res.status(429).json({ error: "Le MJ écrit déjà…" });
  }
  if (!Array.isArray(spellIds)) {
    return res.status(400).json({ error: "Sélection de sorts invalide." });
  }
  if (new Set(spellIds).size !== spellIds.length) {
    return res.status(400).json({ error: "Sélection de sorts en double." });
  }
  const maxPrepared = dnd5eRules.preparedSpellsCount(p.classId, p.level, p.abilityScores);
  if (spellIds.length > maxPrepared) {
    return res.status(400).json({ error: `Trop de sorts sélectionnés : ${spellIds.length} sur ${maxPrepared} autorisés.` });
  }
  const spellsCatalog = dnd5eData.get("spells");
  const maxTier = highestAccessibleSpellTier(p.classId, p.level, p.abilityScores);
  for (const id of spellIds) {
    const spell = spellsCatalog[id];
    if (!spell) return res.status(400).json({ error: `Sort inconnu : ${id}` });
    if (p.classId === "wizard") {
      if (!(p.knownSpells || []).includes(id)) {
        return res.status(400).json({ error: `${spell.name} n'est pas dans le grimoire de ce Magicien.` });
      }
    } else {
      if (!spell.classes?.some((c) => c.index === p.classId)) {
        return res.status(400).json({ error: `${spell.name} n'est pas accessible à cette classe.` });
      }
      if (spell.level > maxTier) {
        return res.status(400).json({ error: `${spell.name} (niveau ${spell.level}) dépasse les emplacements accessibles.` });
      }
    }
  }
  p.preparedSpells = spellIds;
  broadcast({ type: "hp_update", players: sanitizePlayersForBroadcast(gameState.players) });
  res.json({ ok: true, preparedSpells: p.preparedSpells, maxPrepared });
});

// Spell Mastery (Magicien niveau 18, docs/adr/classes/wizard.md chantier 3)
// — choix (ou échange, pas de délai de 8h suivi, voir le document source)
// d'un sort de niveau 1 et d'un sort de niveau 2 du grimoire, castables à
// volonté à leur niveau de base tant qu'ils restent préparés (le gate de
// cast lui-même vit dans POST /action). Body : { player, level1, level2 }.
app.post("/spell-mastery", (req, res) => {
  if (gameState.systemId !== "dnd5e") {
    return res.status(400).json({ error: "Fonctionnalité réservée au système dnd5e." });
  }
  const { player, level1, level2 } = req.body || {};
  if (!player || !gameState.players[player]) {
    return res.status(400).json({ error: "Paramètres invalides" });
  }
  const p = gameState.players[player];
  if (p.classId !== "wizard" || p.level < 18) {
    return res.status(400).json({ error: "Spell Mastery est réservé au Magicien de niveau 18+." });
  }
  if (gameState.combat.active) {
    return res.status(400).json({ error: "Impossible de choisir Spell Mastery en plein combat." });
  }
  if (processing) {
    return res.status(429).json({ error: "Le MJ écrit déjà…" });
  }
  const spellsCatalog = dnd5eData.get("spells");
  const spell1 = spellsCatalog[level1];
  const spell2 = spellsCatalog[level2];
  if (!spell1 || spell1.level !== 1 || !spell1.classes?.some((c) => c.index === "wizard")) {
    return res.status(400).json({ error: "Le premier sort doit être un sort de Magicien de niveau 1." });
  }
  if (!spell2 || spell2.level !== 2 || !spell2.classes?.some((c) => c.index === "wizard")) {
    return res.status(400).json({ error: "Le second sort doit être un sort de Magicien de niveau 2." });
  }
  if (!(p.knownSpells || []).includes(level1) || !(p.knownSpells || []).includes(level2)) {
    return res.status(400).json({ error: "Les deux sorts doivent faire partie du grimoire de ce Magicien." });
  }
  p.spellMastery = { level1, level2 };
  broadcast({ type: "hp_update", players: sanitizePlayersForBroadcast(gameState.players) });
  res.json({ ok: true, spellMastery: p.spellMastery });
});

// Signature Spell (Magicien niveau 20, docs/adr/classes/wizard.md chantier
// 4) — choix (ou échange) de deux sorts de niveau 3 du grimoire, toujours
// considérés comme préparés (voir castableSpellsFor), castables gratuitement
// via un pool de 2 charges partagées (resources.signatureSpellUses). Body :
// { player, spellIds: [id1, id2] }.
app.post("/signature-spells", (req, res) => {
  if (gameState.systemId !== "dnd5e") {
    return res.status(400).json({ error: "Fonctionnalité réservée au système dnd5e." });
  }
  const { player, spellIds } = req.body || {};
  if (!player || !gameState.players[player]) {
    return res.status(400).json({ error: "Paramètres invalides" });
  }
  const p = gameState.players[player];
  if (p.classId !== "wizard" || p.level < 20) {
    return res.status(400).json({ error: "Les sorts signature sont réservés au Magicien de niveau 20+." });
  }
  if (gameState.combat.active) {
    return res.status(400).json({ error: "Impossible de choisir ses sorts signature en plein combat." });
  }
  if (processing) {
    return res.status(429).json({ error: "Le MJ écrit déjà…" });
  }
  if (!Array.isArray(spellIds) || spellIds.length !== 2) {
    return res.status(400).json({ error: "Exactement deux sorts doivent être sélectionnés." });
  }
  if (new Set(spellIds).size !== spellIds.length) {
    return res.status(400).json({ error: "Sélection de sorts en double." });
  }
  const spellsCatalog = dnd5eData.get("spells");
  for (const id of spellIds) {
    const spell = spellsCatalog[id];
    if (!spell || spell.level !== 3 || !spell.classes?.some((c) => c.index === "wizard")) {
      return res.status(400).json({ error: `${spell?.name || id} doit être un sort de Magicien de niveau 3.` });
    }
    if (!(p.knownSpells || []).includes(id)) {
      return res.status(400).json({ error: `${spell.name} n'est pas dans le grimoire de ce Magicien.` });
    }
  }
  p.signatureSpells = spellIds;
  broadcast({ type: "hp_update", players: sanitizePlayersForBroadcast(gameState.players) });
  res.json({ ok: true, signatureSpells: p.signatureSpells });
});

// Résilience infernale (Fiendish Resilience, Occultiste Fiélon niveau 10,
// docs/adr/classes/warlock.md 2c) — choix d'un type de dégâts hors combat,
// changeable à chaque repos court ou long (RAW), calquée sur /prepare-spells.
// Body: { player, damageType }.
app.post("/fiendish-resilience", (req, res) => {
  if (gameState.systemId !== "dnd5e") {
    return res.status(400).json({ error: "Fonctionnalité réservée au système dnd5e." });
  }
  const { player, damageType } = req.body || {};
  if (!player || !gameState.players[player]) {
    return res.status(400).json({ error: "Paramètres invalides" });
  }
  const p = gameState.players[player];
  if (p.classId !== "warlock" || p.subclass !== "fiend" || p.level < 10) {
    return res.status(400).json({ error: "Résilience infernale est réservée à l'Occultiste Fiélon de niveau 10+." });
  }
  if (gameState.combat.active) {
    return res.status(400).json({ error: "Impossible de choisir un type de dégâts en plein combat." });
  }
  if (processing) {
    return res.status(429).json({ error: "Le MJ écrit déjà…" });
  }
  if (!dnd5eData.get("damageTypes")[damageType]) {
    return res.status(400).json({ error: `Type de dégâts invalide : ${damageType}` });
  }
  p.fiendishResilienceType = damageType;
  broadcast({ type: "hp_update", players: sanitizePlayersForBroadcast(gameState.players) });
  res.json({ ok: true, fiendishResilienceType: p.fiendishResilienceType });
});

// Réactions à cases à cocher (docs/adr/classes/rogue.md chantier
// "Réactions") — active/désactive une réaction à l'avance, appliquée
// automatiquement par le serveur quand son déclencheur survient (voir
// gm.js#resolveMonsterTurn pour Esquive expéditive). Utilisable à tout
// moment, en et hors combat — ce n'est pas une action qui consomme un tour.
// Body: { player, reactionId, enabled }.
app.post("/reactions", (req, res) => {
  if (gameState.systemId !== "dnd5e") {
    return res.status(400).json({ error: "Fonctionnalité réservée au système dnd5e." });
  }
  const { player, reactionId, enabled } = req.body || {};
  if (!player || !gameState.players[player]) {
    return res.status(400).json({ error: "Paramètres invalides" });
  }
  const p = gameState.players[player];
  const definition = dnd5eReactions.reactionDefinition(reactionId);
  if (!definition) {
    return res.status(400).json({ error: `Réaction inconnue : ${reactionId}` });
  }
  if (!definition.requires(p)) {
    return res.status(400).json({ error: `Prérequis non rempli pour ${definition.label}.` });
  }
  const current = new Set(p.reactionsEnabled || []);
  if (enabled) current.add(reactionId);
  else current.delete(reactionId);
  p.reactionsEnabled = [...current];
  broadcast({ type: "hp_update", players: sanitizePlayersForBroadcast(gameState.players) });
  res.json({ ok: true, reactionsEnabled: p.reactionsEnabled });
});

// Flexible Casting (Ensorceleur) — retirée d'ici, migrée vers le registre
// bonusAction de POST /action (docs/adr/classes/sorcerer.md chantier 1) :
// les deux sens (create-spell-slot/convert-spell-slot) sont RAW une action
// bonus, utilisable en et hors combat, pas une action hors-tour calquée sur
// /rest — voir bonus-actions.js et le bloc bonusAction de POST /action.

// Récupération arcanique (Magicien, phase 24) — restaure des emplacements de
// sorts dépensés totalisant un nombre de niveaux <= resources.arcaneRecovery.current,
// niveaux 1-5 uniquement (RAW), calquée sur /rest (hors combat). Contrairement
// à Flexible Casting ci-dessus, plafonnée au maximum normal (RAW-exact : une
// vraie récupération d'emplacements dépensés, jamais un excédent). Body:
// { player, slots: [{level, count}, ...] }.
app.post("/arcane-recovery", (req, res) => {
  if (gameState.systemId !== "dnd5e") {
    return res.status(400).json({ error: "Fonctionnalité réservée au système dnd5e." });
  }
  const { player, slots } = req.body || {};
  if (!player || !gameState.players[player]) {
    return res.status(400).json({ error: "Paramètres invalides" });
  }
  const p = gameState.players[player];
  if (p.classId !== "wizard") {
    return res.status(400).json({ error: "Seul un Magicien peut utiliser la Récupération arcanique." });
  }
  if (gameState.combat.active) {
    return res.status(400).json({ error: "Impossible en plein combat." });
  }
  if (processing) {
    return res.status(429).json({ error: "Le MJ écrit déjà…" });
  }
  if (!Array.isArray(slots) || slots.length === 0) {
    return res.status(400).json({ error: "Aucun emplacement sélectionné." });
  }
  if (slots.some((s) => !Number.isInteger(s.level) || s.level < 1 || s.level >= 6 || !Number.isInteger(s.count) || s.count <= 0)) {
    return res.status(400).json({ error: "Sélection invalide (niveaux 1-5 uniquement, quantités positives)." });
  }
  const totalLevels = slots.reduce((sum, s) => sum + s.level * s.count, 0);
  const pool = p.resources.arcaneRecovery;
  if (!pool || pool.current < totalLevels) {
    return res.status(400).json({ error: "Budget de Récupération arcanique insuffisant." });
  }
  // Validation complète AVANT toute mutation (pattern déjà utilisé pour
  // l'Apposition des mains, plus haut) — un emplacement individuel qui
  // dépasserait son max gaspillerait silencieusement du budget sans erreur.
  for (const { level, count } of slots) {
    const slot = p.resources[`spellSlot${level}`];
    if (!slot || slot.current + count > slot.max) {
      return res.status(400).json({ error: `Récupération de niveau ${level} dépasse le maximum disponible.` });
    }
  }
  for (const { level, count } of slots) {
    p.resources[`spellSlot${level}`].current += count;
  }
  pool.current -= totalLevels;
  broadcast({ type: "hp_update", players: sanitizePlayersForBroadcast(gameState.players) });
  res.json({ ok: true, resources: p.resources });
});

// Natural Recovery (Druide Cercle de la Terre, docs/adr/classes/druid.md) —
// calquée sur /arcane-recovery ci-dessus (même mécanique de budget de
// niveaux cumulés), seules la classe/sous-classe et la ressource diffèrent.
// Body: { player, slots: [{level, count}, ...] }.
app.post("/natural-recovery", (req, res) => {
  if (gameState.systemId !== "dnd5e") {
    return res.status(400).json({ error: "Fonctionnalité réservée au système dnd5e." });
  }
  const { player, slots } = req.body || {};
  if (!player || !gameState.players[player]) {
    return res.status(400).json({ error: "Paramètres invalides" });
  }
  const p = gameState.players[player];
  if (p.classId !== "druid" || p.subclass !== "land") {
    return res.status(400).json({ error: "Natural Recovery est réservé au Druide du Cercle de la Terre." });
  }
  if (gameState.combat.active) {
    return res.status(400).json({ error: "Impossible en plein combat." });
  }
  if (processing) {
    return res.status(429).json({ error: "Le MJ écrit déjà…" });
  }
  if (!Array.isArray(slots) || slots.length === 0) {
    return res.status(400).json({ error: "Aucun emplacement sélectionné." });
  }
  if (slots.some((s) => !Number.isInteger(s.level) || s.level < 1 || s.level >= 6 || !Number.isInteger(s.count) || s.count <= 0)) {
    return res.status(400).json({ error: "Sélection invalide (niveaux 1-5 uniquement, quantités positives)." });
  }
  const totalLevels = slots.reduce((sum, s) => sum + s.level * s.count, 0);
  const pool = p.resources.naturalRecovery;
  if (!pool || pool.current < totalLevels) {
    return res.status(400).json({ error: "Budget de Natural Recovery insuffisant." });
  }
  // Validation complète AVANT toute mutation (même pattern que /arcane-recovery).
  for (const { level, count } of slots) {
    const slot = p.resources[`spellSlot${level}`];
    if (!slot || slot.current + count > slot.max) {
      return res.status(400).json({ error: `Récupération de niveau ${level} dépasse le maximum disponible.` });
    }
  }
  for (const { level, count } of slots) {
    p.resources[`spellSlot${level}`].current += count;
  }
  pool.current -= totalLevels;
  broadcast({ type: "hp_update", players: sanitizePlayersForBroadcast(gameState.players) });
  res.json({ ok: true, resources: p.resources });
});

// --- Montée de niveau (campagnes dnd5e) -------------------------------------

// Résout une montée de niveau en attente (voir game-state.js#checkLevelUp).
// Body: { player, hpChoice: "fixed"|"rolled", rolledHpValue?, chosenSpells?,
//         chosenSubclass?, replaceSpell?: {oldSpellId,newSpellId}, asiChoice? }
app.post("/level-up", (req, res) => {
  const {
    player: playerId,
    hpChoice,
    rolledHpValue,
    chosenSpells,
    chosenSubclass,
    replaceSpell,
    asiChoice,
    arcanumChoices,
    chosenInvocations,
    expertiseChoices,
    chosenMagicalSecrets,
    chosenFavoredEnemy,
    chosenMetamagic,
  } = req.body || {};
  if (!gameState.campaignId) {
    return res.status(400).json({ error: "Fonctionnalité réservée aux campagnes dnd5e." });
  }
  const player = gameState.players[playerId];
  const pending = gameState.pendingLevelUp[playerId];
  if (!player || !pending) {
    return res.status(400).json({ error: "Aucune montée de niveau en attente pour ce joueur." });
  }
  if (!["fixed", "rolled"].includes(hpChoice)) {
    return res.status(400).json({ error: "Choix de PV invalide (attendu : fixed|rolled)." });
  }

  let hpGain;
  if (hpChoice === "fixed") {
    hpGain = pending.fixedHpGain;
  } else {
    if (!Number.isInteger(rolledHpValue) || rolledHpValue < 1 || rolledHpValue > pending.hitDie) {
      return res.status(400).json({ error: `Jet de PV invalide (1-${pending.hitDie}).` });
    }
    hpGain = rolledHpValue;
  }

  if (pending.spellChoiceRequired) {
    if (!Array.isArray(chosenSpells) || chosenSpells.length !== pending.spellsToLearn) {
      return res.status(400).json({ error: `Sélection de ${pending.spellsToLearn} sort(s) requise.` });
    }
    if (new Set(chosenSpells).size !== chosenSpells.length) {
      return res.status(400).json({ error: "Sélection de sorts en double." });
    }
    const spellsCatalog = dnd5eData.get("spells");
    const maxTier = highestAccessibleSpellTier(player.classId, pending.toLevel, player.abilityScores);
    for (const id of chosenSpells) {
      const spell = spellsCatalog[id];
      if (!spell) return res.status(400).json({ error: `Sort inconnu : ${id}` });
      if (!spell.classes?.some((c) => c.index === player.classId)) {
        return res.status(400).json({ error: `${spell.name} n'est pas accessible à cette classe.` });
      }
      if (spell.level > maxTier) {
        return res.status(400).json({ error: `${spell.name} (niveau ${spell.level}) dépasse les emplacements accessibles.` });
      }
      if ((player.knownSpells || []).includes(id)) {
        return res.status(400).json({ error: `${spell.name} est déjà connu.` });
      }
    }
  }

  if (pending.subclassChoiceRequired) {
    const validIds = (pending.availableSubclasses || []).map((s) => s.index);
    if (!chosenSubclass || !validIds.includes(chosenSubclass)) {
      return res.status(400).json({ error: "Sous-classe invalide ou manquante." });
    }
  }

  // Expertise (Voleur niveau 6, Barde niveaux 3/10) — docs/adr/classes/rogue.md.
  // Sous-ensemble des compétences déjà maîtrisées, disjoint de ce qui est déjà
  // Expertise (pas un re-choix des mêmes compétences).
  if (pending.expertiseChoiceRequired) {
    if (!Array.isArray(expertiseChoices) || expertiseChoices.length !== pending.expertiseSlotsToChoose) {
      return res.status(400).json({ error: `Sélection de ${pending.expertiseSlotsToChoose} compétence(s) en Expertise requise.` });
    }
    if (new Set(expertiseChoices).size !== expertiseChoices.length) {
      return res.status(400).json({ error: "Compétences en Expertise en double." });
    }
    for (const id of expertiseChoices) {
      if (!(player.skillProficiencies || []).includes(id)) {
        return res.status(400).json({ error: `Expertise requiert une compétence déjà maîtrisée : "${id}".` });
      }
      if ((player.expertiseSkills || []).includes(id)) {
        return res.status(400).json({ error: `"${id}" est déjà en Expertise.` });
      }
    }
  }

  // Ennemi juré (Favored Enemy, Rôdeur niveaux 6/14, docs/adr/classes/
  // ranger.md) — 1 type par occurrence, parmi les 14 types SRD, jamais déjà choisi.
  if (pending.favoredEnemyChoiceRequired) {
    if (!dnd5eFavoredEnemy.FAVORED_ENEMY_TYPES.includes(chosenFavoredEnemy)) {
      return res.status(400).json({ error: `Type d'ennemi juré invalide : ${chosenFavoredEnemy}` });
    }
    if ((player.favoredEnemies || []).includes(chosenFavoredEnemy)) {
      return res.status(400).json({ error: `"${chosenFavoredEnemy}" est déjà un ennemi juré.` });
    }
  }

  // Métamagie (Ensorceleur niveaux 3/10/17, docs/adr/classes/sorcerer.md
  // chantier 2) — N options par occurrence (2 au niveau 3, 1 aux niveaux
  // 10/17), disjointes de celles déjà connues.
  if (pending.metamagicChoiceRequired) {
    if (!Array.isArray(chosenMetamagic) || chosenMetamagic.length !== pending.metamagicSlotsToChoose) {
      return res.status(400).json({ error: `Sélection de ${pending.metamagicSlotsToChoose} option(s) de Métamagie requise.` });
    }
    if (new Set(chosenMetamagic).size !== chosenMetamagic.length) {
      return res.status(400).json({ error: "Options de Métamagie en double." });
    }
    for (const id of chosenMetamagic) {
      if (!dnd5eMetamagic.metamagicDefinition(id)) {
        return res.status(400).json({ error: `Option de Métamagie inconnue : ${id}` });
      }
      if ((player.knownMetamagic || []).includes(id)) {
        return res.status(400).json({ error: `"${dnd5eMetamagic.metamagicDefinition(id).label}" est déjà connue.` });
      }
    }
  }

  // Secrets magiques (Magical Secrets, Barde niveaux 10/14/18, docs/adr/
  // classes/bard.md chantier E) — 2 sorts dans N'IMPORTE QUELLE classe
  // (contrairement au choix de sorts normal ci-dessus), niveau ≤ plus haut
  // palier accessible au Barde à ce niveau, jamais déjà connu.
  if (pending.magicalSecretsChoiceRequired) {
    if (!Array.isArray(chosenMagicalSecrets) || chosenMagicalSecrets.length !== 2) {
      return res.status(400).json({ error: "Sélection de 2 sorts (Secrets magiques) requise." });
    }
    if (new Set(chosenMagicalSecrets).size !== chosenMagicalSecrets.length) {
      return res.status(400).json({ error: "Sélection de Secrets magiques en double." });
    }
    const spellsCatalog = dnd5eData.get("spells");
    const maxTier = highestAccessibleSpellTier(player.classId, pending.toLevel, player.abilityScores);
    for (const id of chosenMagicalSecrets) {
      const spell = spellsCatalog[id];
      if (!spell) return res.status(400).json({ error: `Sort inconnu : ${id}` });
      if (spell.level > maxTier) {
        return res.status(400).json({ error: `${spell.name} (niveau ${spell.level}) dépasse les emplacements accessibles.` });
      }
      if ((player.knownSpells || []).includes(id) || chosenMagicalSecrets.filter((x) => x === id).length > 1) {
        return res.status(400).json({ error: `${spell.name} est déjà connu.` });
      }
    }
  }

  // Arcanums mystiques (Occultiste, phase 18) — distinct du choix de sorts
  // normal ci-dessus : un sort de niveau EXACT (6 à 9) par palier débloqué,
  // pas plafonné par highestAccessibleSpellTier (le Pact Magic ne dépasse
  // jamais l'emplacement de niveau 5, c'est justement tout l'intérêt de
  // l'Arcanum mystique).
  const arcanumSpellsToAdd = [];
  if ((pending.arcanumLevelsToChoose || []).length > 0) {
    const spellsCatalog = dnd5eData.get("spells");
    const choices = arcanumChoices || {};
    for (const tier of pending.arcanumLevelsToChoose) {
      const spellId = choices[tier] ?? choices[String(tier)];
      if (!spellId) return res.status(400).json({ error: `Choix d'un Arcanum mystique de niveau ${tier} requis.` });
      const spell = spellsCatalog[spellId];
      if (!spell) return res.status(400).json({ error: `Sort inconnu : ${spellId}` });
      if (!spell.classes?.some((c) => c.index === "warlock")) {
        return res.status(400).json({ error: `${spell.name} n'est pas accessible à l'Occultiste.` });
      }
      if (spell.level !== tier) {
        return res.status(400).json({ error: `${spell.name} (niveau ${spell.level}) doit être exactement de niveau ${tier} pour cet Arcanum mystique.` });
      }
      if ((player.knownSpells || []).includes(spellId) || arcanumSpellsToAdd.includes(spellId)) {
        return res.status(400).json({ error: `${spell.name} est déjà connu.` });
      }
      arcanumSpellsToAdd.push(spellId);
    }
  }

  // Invocations occultes (Occultiste, phase 19) — nombre fixe de choix
  // (pending.invocationsToChoose), filtrées par prerequisiteLevel <= niveau
  // après montée et non déjà connues (player.invocations, même schéma que
  // player.feats).
  const invocationsToAdd = [];
  if (pending.invocationsToChoose > 0) {
    if (!Array.isArray(chosenInvocations) || chosenInvocations.length !== pending.invocationsToChoose) {
      return res.status(400).json({ error: `Sélection de ${pending.invocationsToChoose} invocation(s) occulte(s) requise.` });
    }
    if (new Set(chosenInvocations).size !== chosenInvocations.length) {
      return res.status(400).json({ error: "Sélection d'invocations en double." });
    }
    const invocationsCatalog = dnd5eData.get("invocations");
    for (const id of chosenInvocations) {
      const invocation = invocationsCatalog[id];
      if (!invocation) return res.status(400).json({ error: `Invocation inconnue : ${id}` });
      if (pending.toLevel < (invocation.prerequisiteLevel || 1)) {
        return res.status(400).json({ error: `${invocation.name} nécessite le niveau ${invocation.prerequisiteLevel}.` });
      }
      if ((player.invocations || []).includes(id)) {
        return res.status(400).json({ error: `${invocation.name} est déjà connue.` });
      }
      // Rafale occulte amplifiée exige de connaître Rafale occulte (Eldritch
      // Blast) — seul prérequis de sort du catalogue de départ, vérifié
      // explicitement plutôt que génériquement (pas d'autre cas pour l'instant).
      if (id === "agonizing-blast" && !(player.knownSpells || []).includes("eldritch-blast")) {
        return res.status(400).json({ error: `${invocation.name} nécessite de connaître Rafale occulte (Eldritch Blast).` });
      }
      invocationsToAdd.push(id);
    }
  }

  let spellSwap = null;
  if (replaceSpell) {
    if (!pending.spellSwapAvailable) {
      return res.status(400).json({ error: "Échange de sort non disponible pour cette classe." });
    }
    const { oldSpellId, newSpellId } = replaceSpell;
    if (!(player.knownSpells || []).includes(oldSpellId)) {
      return res.status(400).json({ error: "Le sort à remplacer n'est pas connu." });
    }
    const spellsCatalog = dnd5eData.get("spells");
    const newSpell = spellsCatalog[newSpellId];
    if (!newSpell) return res.status(400).json({ error: `Sort inconnu : ${newSpellId}` });
    if (!newSpell.classes?.some((c) => c.index === player.classId)) {
      return res.status(400).json({ error: `${newSpell.name} n'est pas accessible à cette classe.` });
    }
    const maxTier = highestAccessibleSpellTier(player.classId, pending.toLevel, player.abilityScores);
    if (newSpell.level > maxTier) {
      return res.status(400).json({ error: `${newSpell.name} (niveau ${newSpell.level}) dépasse les emplacements accessibles.` });
    }
    if (
      newSpellId === oldSpellId ||
      (player.knownSpells || []).includes(newSpellId) ||
      (chosenSpells || []).includes(newSpellId)
    ) {
      return res.status(400).json({ error: `${newSpell.name} est déjà connu.` });
    }
    spellSwap = { oldSpellId, newSpellId };
  }

  if (pending.asiChoiceRequired) {
    if (!asiChoice || !["ability", "feat"].includes(asiChoice.type)) {
      return res.status(400).json({ error: "Choix d'amélioration de caractéristiques ou de talent requis." });
    }
    if (asiChoice.type === "ability") {
      const increases = asiChoice.abilityIncreases || {};
      const keys = Object.keys(increases);
      const ABILS = ["str", "dex", "con", "int", "wis", "cha"];
      if (keys.some((k) => !ABILS.includes(k))) {
        return res.status(400).json({ error: "Caractéristique invalide." });
      }
      if (keys.some((k) => increases[k] < 1 || increases[k] > 2)) {
        return res.status(400).json({ error: "Incrément invalide (1 ou 2 par caractéristique)." });
      }
      if (Object.values(increases).reduce((s, v) => s + v, 0) !== 2) {
        return res.status(400).json({ error: "Le total des incréments doit être de 2." });
      }
      for (const k of keys) {
        if ((player.abilityScores?.[k] ?? 10) + increases[k] > 20) {
          return res.status(400).json({ error: `${k.toUpperCase()} dépasserait 20.` });
        }
      }
    } else {
      const feat = dnd5eData.get("feats")[asiChoice.featId];
      if (!feat) return res.status(400).json({ error: `Talent inconnu : ${asiChoice.featId}` });
      if ((player.feats || []).includes(asiChoice.featId)) {
        return res.status(400).json({ error: `${feat.name} est déjà acquis.` });
      }
      // Initié à la magie (Magic Initiate, phase 20) : choix supplémentaire de
      // 2 cantrips + 1 sort de niveau 1 d'une liste (Clerc/Druide/Magicien).
      if (asiChoice.featId === "magic-initiate") {
        const { spellList, cantrips, levelOneSpell } = asiChoice.magicInitiateChoice || {};
        if (!["cleric", "druid", "wizard"].includes(spellList)) {
          return res.status(400).json({ error: "Liste de sorts invalide pour Initié à la magie (Clerc, Druide ou Magicien)." });
        }
        if (!Array.isArray(cantrips) || cantrips.length !== 2) {
          return res.status(400).json({ error: "Choisis exactement 2 cantrips pour Initié à la magie." });
        }
        if (!levelOneSpell) {
          return res.status(400).json({ error: "Choisis un sort de niveau 1 pour Initié à la magie." });
        }
        const allChosen = [...cantrips, levelOneSpell];
        if (new Set(allChosen).size !== allChosen.length) {
          return res.status(400).json({ error: "Sélection de sorts en double pour Initié à la magie." });
        }
        const spellsCatalog = dnd5eData.get("spells");
        for (const id of allChosen) {
          const spell = spellsCatalog[id];
          if (!spell) return res.status(400).json({ error: `Sort inconnu : ${id}` });
          if (!spell.classes?.some((c) => c.index === spellList)) {
            return res.status(400).json({ error: `${spell.name} n'est pas dans la liste de sorts choisie.` });
          }
          if ((player.knownSpells || []).includes(id)) {
            return res.status(400).json({ error: `${spell.name} est déjà connu.` });
          }
        }
        for (const id of cantrips) {
          if (spellsCatalog[id].level !== 0) {
            return res.status(400).json({ error: `${spellsCatalog[id].name} n'est pas un cantrip.` });
          }
        }
        if (spellsCatalog[levelOneSpell].level !== 1) {
          return res.status(400).json({ error: `${spellsCatalog[levelOneSpell].name} doit être un sort de niveau 1.` });
        }
      }
    }
  }

  player.level = pending.toLevel;
  player.maxHp += hpGain;
  player.hp += hpGain;
  // Cas rare : montée de niveau résolue alors que le joueur était encore
  // stabilisé (0 PV, hors combat) — les PV gagnés le font remonter au-dessus
  // de 0, il n'a plus de raison de rester marqué comme tel.
  if (player.hp > 0 && (player.dying || player.stable)) clearDeathSaveState(player);
  // Slippery Mind (Voleur niveau 15, docs/adr/classes/rogue.md) — maîtrise
  // automatique aux jets de sauvegarde SAG, pas un choix joueur (RAW fixe),
  // appliquée directement au passage de niveau plutôt que via un pending.
  if (player.classId === "rogue" && pending.toLevel === 15) {
    player.bonusSavingThrowProficiencies = [...new Set([...(player.bonusSavingThrowProficiencies || []), "wis"])];
  }
  if (pending.spellChoiceRequired) {
    player.knownSpells = [...(player.knownSpells || []), ...chosenSpells];
  }
  if (arcanumSpellsToAdd.length > 0) {
    player.knownSpells = [...(player.knownSpells || []), ...arcanumSpellsToAdd];
  }
  if (invocationsToAdd.length > 0) {
    player.invocations = [...(player.invocations || []), ...invocationsToAdd];
  }
  if (pending.subclassChoiceRequired) {
    player.subclass = chosenSubclass;
  }
  if (pending.expertiseChoiceRequired) {
    player.expertiseSkills = [...(player.expertiseSkills || []), ...expertiseChoices];
  }
  if (pending.magicalSecretsChoiceRequired) {
    player.knownSpells = [...(player.knownSpells || []), ...chosenMagicalSecrets];
  }
  if (pending.favoredEnemyChoiceRequired) {
    player.favoredEnemies = [...(player.favoredEnemies || []), chosenFavoredEnemy];
  }
  if (pending.metamagicChoiceRequired) {
    player.knownMetamagic = [...(player.knownMetamagic || []), ...chosenMetamagic];
  }
  if (spellSwap) {
    player.knownSpells = player.knownSpells.filter((id) => id !== spellSwap.oldSpellId).concat(spellSwap.newSpellId);
  }
  if (pending.asiChoiceRequired) {
    if (asiChoice.type === "ability") {
      player.abilityScores = { ...player.abilityScores };
      for (const [k, v] of Object.entries(asiChoice.abilityIncreases)) {
        player.abilityScores[k] = (player.abilityScores[k] ?? 10) + v;
      }
    } else {
      player.feats = [...(player.feats || []), asiChoice.featId];
      if (asiChoice.featId === "magic-initiate") {
        const { cantrips, levelOneSpell } = asiChoice.magicInitiateChoice;
        player.knownSpells = [...(player.knownSpells || []), ...cantrips, levelOneSpell];
      }
    }
  }
  // applyLevelUp après l'ASI : les formules basées sur les caractéristiques
  // (ex. Inspiration bardique, CHA) doivent voir les nouvelles valeurs dès ce
  // niveau si l'ASI vient de les augmenter.
  player.resources = dnd5eResources.applyLevelUp(player.resources, player.classId, player.level, player.abilityScores, player.feats);
  // Mémorise quel sort précis est castable via magicInitiateCast (phase 20) —
  // réutilise le champ resources déjà persisté plutôt qu'une colonne dédiée,
  // le sort choisi ne varie jamais après la sélection du talent.
  if (asiChoice?.featId === "magic-initiate" && player.resources.magicInitiateCast) {
    player.resources.magicInitiateCast.spellId = asiChoice.magicInitiateChoice.levelOneSpell;
  }
  delete gameState.pendingLevelUp[playerId];

  if (player.campaignCharacterId) {
    db.upsertCampaignCharacter({
      id: player.campaignCharacterId,
      campaignId: gameState.campaignId,
      playerSlug: playerId,
      name: player.name,
      class: player.classId,
      level: player.level,
      xp: player.xp,
      hpMax: player.maxHp,
      hpCurrent: player.hp,
      inventory: player.inventory,
      knownSpells: player.knownSpells,
      subclass: player.subclass,
      resources: player.resources,
      abilityScores: player.abilityScores,
      feats: player.feats || [],
      invocations: player.invocations || [],
      personalQuestStatus: player.personalQuestStatus,
      source: player.source,
      pendingLevelUp: null,
      preparedSpells: player.preparedSpells || [],
      expertiseSkills: player.expertiseSkills || [],
      reactionsEnabled: player.reactionsEnabled || [],
      favoredEnemies: player.favoredEnemies || [],
      bonusSavingThrowProficiencies: player.bonusSavingThrowProficiencies || [],
      knownMetamagic: player.knownMetamagic || [],
      fiendishResilienceType: player.fiendishResilienceType || null,
      spellMastery: player.spellMastery || null,
      signatureSpells: player.signatureSpells || [],
      ...campaignDeathFields(player),
    });
    db.touchCampaign(gameState.campaignId);
  }

  broadcast({ type: "level_up_resolved", player: playerId, level: player.level });
  broadcast({ type: "hp_update", players: sanitizePlayersForBroadcast(gameState.players) });

  // Enchaîne si l'XP franchit encore un seuil (saut de plusieurs niveaux d'un coup).
  if (checkLevelUp(playerId)) {
    broadcast({ type: "level_up_available", player: playerId, ...gameState.pendingLevelUp[playerId] });
  }

  res.json({ ok: true, level: player.level, maxHp: player.maxHp, hp: player.hp });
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
  const ITEMS = getItemCatalog();
  const item = ITEMS[instance.itemId];
  if (!item || !equippableCategories().includes(item.category)) {
    return res.status(400).json({ error: "Cet objet ne peut pas être équipé." });
  }
  if (instance.equipped) {
    return res.status(400).json({ error: "Cet objet est déjà équipé." });
  }
  // Léger : prérequis de statistique (force/dextérité/...).
  if (item.statRequirement) {
    const { stat, min } = item.statRequirement;
    if ((player.stats[stat] || 0) < min) {
      return res.status(400).json({
        error: `Prérequis non atteint : ${stat} ≥ ${min} requis pour équiper ${item.name}.`,
      });
    }
  }
  // dnd5e : prérequis de Force pour les armures lourdes.
  if (item.armor?.strMinimum) {
    const str = player.abilityScores?.str ?? 10;
    if (str < item.armor.strMinimum) {
      return res.status(400).json({
        error: `Prérequis non atteint : Force ≥ ${item.armor.strMinimum} requise pour équiper ${item.name}.`,
      });
    }
  }
  const slot = equipSlot(item);
  if (EXCLUSIVE_EQUIP_SLOTS.has(slot)) {
    for (const inst of player.inventory) {
      const other = ITEMS[inst.itemId];
      if (inst.equipped && other && equipSlot(other) === slot) {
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
  const item = getItemCatalog()[instance.itemId];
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

// Achat auprès d'un marchand PNJ (phase 28, chantier marchand) — dnd5e
// uniquement, aucun appel MJ (le serveur résout le prix/stock/monnaie, même
// philosophie que le reste du contrat dnd5e : "le serveur calcule, le MJ
// narre"). La boutique s'ouvre via la balise [BOUTIQUE:...] (gm.js) mais
// cette route reste appelable tant que gameState.merchants[merchantId]
// existe, sans dépendre d'un état "ouverte"/"fermée" côté serveur — confiance
// assumée entre joueurs coopératifs, comme partout ailleurs sur la plateforme.
app.post("/action-shop-buy", (req, res) => {
  const { player: playerId, merchantId, itemId, quantity } = req.body || {};
  if (!gameState.started || gameState.finished) {
    return res.status(400).json({ error: "La partie n'est pas en cours." });
  }
  const player = gameState.players[playerId];
  if (!player) return res.status(400).json({ error: "Joueur inconnu." });
  const merchant = gameState.merchants[merchantId];
  if (!merchant) return res.status(400).json({ error: "Marchand inconnu." });
  const qty = Math.max(1, parseInt(quantity, 10) || 1);
  const stockEntry = merchant.stock.find((e) => e.itemId === itemId);
  if (!stockEntry) return res.status(400).json({ error: "Cet objet n'est pas en vente chez ce marchand." });
  if (stockEntry.quantity != null && stockEntry.quantity < qty) {
    return res.status(400).json({ error: "Stock insuffisant." });
  }
  const catalogItem = dnd5eSystem.getItems()[itemId];
  if (!catalogItem) return res.status(400).json({ error: "Objet inconnu du catalogue." });
  const priceCp = dnd5eCurrency.normalizeCostToCp(stockEntry.price) * qty;
  if (walletValueCp(player) < priceCp) {
    return res.status(400).json({ error: "Monnaie insuffisante." });
  }

  setWalletValueCp(player, walletValueCp(player) - priceCp);
  grantItem(player, catalogItem, qty);
  if (stockEntry.quantity != null) {
    stockEntry.quantity -= qty;
    // Persistance immédiate du stock entamé (comme checkLevelUp pour
    // pendingLevelUp) — survit à un redémarrage/reprise de campagne, plutôt
    // que de dépendre du timer d'autosave comme le reste de l'inventaire.
    if (gameState.campaignId) {
      const merchantsState = db.getMerchantsState(gameState.campaignId);
      merchantsState[merchantId] = merchantsState[merchantId] || {};
      merchantsState[merchantId][itemId] = stockEntry.quantity;
      db.setMerchantsState(gameState.campaignId, merchantsState);
    }
  }
  // Persistance immédiate de l'inventaire/la bourse de l'acheteur — sans ça,
  // un crash entre cet achat et le prochain autosave laisserait le stock du
  // marchand déjà décompté (ci-dessus) alors que le paiement du joueur
  // n'aurait jamais été enregistré (incohérence détectée en vérification
  // manuelle, voir docs/adr/systemes_jeu_multiples/28-phase-28-marchand.md).
  if (player.campaignCharacterId) {
    db.upsertCampaignCharacter({
      id: player.campaignCharacterId,
      campaignId: gameState.campaignId,
      playerSlug: playerId,
      name: player.name,
      class: player.classId,
      level: player.level,
      xp: player.xp,
      hpMax: player.maxHp,
      hpCurrent: player.hp,
      inventory: player.inventory,
      knownSpells: player.knownSpells,
      subclass: player.subclass,
      resources: player.resources,
      abilityScores: player.abilityScores,
      feats: player.feats || [],
      invocations: player.invocations || [],
      personalQuestStatus: player.personalQuestStatus,
      source: player.source,
      pendingLevelUp: gameState.pendingLevelUp[playerId] || null,
      preparedSpells: player.preparedSpells || [],
      expertiseSkills: player.expertiseSkills || [],
      reactionsEnabled: player.reactionsEnabled || [],
      favoredEnemies: player.favoredEnemies || [],
      bonusSavingThrowProficiencies: player.bonusSavingThrowProficiencies || [],
      knownMetamagic: player.knownMetamagic || [],
      fiendishResilienceType: player.fiendishResilienceType || null,
      spellMastery: player.spellMastery || null,
      signatureSpells: player.signatureSpells || [],
      ...campaignDeathFields(player),
    });
  }

  sendToPlayer(playerId, { type: "inventory_update", inventory: player.inventory });
  broadcast({ type: "shop_update", merchantId, stock: merchant.stock });
  res.json({ ok: true, inventory: player.inventory, stock: merchant.stock });
});

// Cuisine un aliment cru (mécanique, ne déclenche pas d'appel MJ).
app.post("/action-cook", (req, res) => {
  const { player: playerId, instanceId } = req.body || {};
  const player = gameState.players[playerId];
  if (!player) return res.status(400).json({ error: "Joueur inconnu." });
  const instance = findInventoryInstance(player, instanceId);
  if (!instance) return res.status(404).json({ error: "Objet introuvable." });
  const item = getItemCatalog()[instance.itemId];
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
  const item = getItemCatalog()[instance.itemId];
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
    broadcastDevLog(`Tour de ${player.name} (objet)`);
    broadcast({ type: "gm_message", text: stripTags(narration), timestamp: Date.now() });
    broadcast({ type: "hp_update", players: sanitizePlayersForBroadcast(gameState.players) });
    syncScenarioProgress();
    if (gameState.pendingRollFor) {
      broadcast({ type: "roll_requested", player: gameState.pendingRollFor.player });
    }
    if (gameState.finished) {
      broadcast({ type: "game_over", message: resolveGameOverMessage() });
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

// dnd5e uniquement : usage générique d'un objet magique (potion, parchemin,
// baguette, objet merveilleux...) — contrairement au système léger, ces
// objets sont trop variés pour une action dédiée par sous-type ; le MJ IA
// interprète narrativement l'effet plutôt qu'une mécanique de jeu dédiée.
app.post("/action-item-use", (req, res) => {
  const { player, instanceId } = req.body || {};
  runItemAction(res, player, instanceId, (item, p) => `${p.name} utilise ${item.name}.`, {
    requiredCategory: "magic",
  });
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
  const item = getItemCatalog()[instance.itemId];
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
  const item = getItemCatalog()[pending.itemId];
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
    broadcastDevLog(`Tour de ${source.name} (objet sur ${target.name})`);
    broadcast({ type: "gm_message", text: stripTags(narration), timestamp: Date.now() });
    broadcast({ type: "hp_update", players: sanitizePlayersForBroadcast(gameState.players) });
    syncScenarioProgress();
    if (gameState.pendingRollFor) {
      broadcast({ type: "roll_requested", player: gameState.pendingRollFor.player });
    }
    if (gameState.finished) {
      broadcast({ type: "game_over", message: resolveGameOverMessage() });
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

// Mode développeur : le system prompt courant (bloc stable + bloc volatile),
// tiré à la demande par le panneau dev côté client à l'ouverture — jamais
// poussé en SSE à chaque tour (le bloc stable peut être volumineux en dnd5e,
// c'est justement ce qui est mis en cache côté fournisseur MJ, voir gm.js#buildSystemPrompt).
app.get("/dev/system-prompt", (_req, res) => {
  res.json(buildSystemPrompt());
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
    systemId: gameState.systemId || "leger",
    devMode: gameState.devMode,
    configured: gameState.configured,
    started: gameState.started,
    finished: gameState.finished,
    objective: gameState.objective,
    intro: gameState.scenario?.intro || "",
    title: gameState.scenario?.title || "",
    players: sanitizePlayersForBroadcast(gameState.players),
    combat: gameState.combat,
    shortRestsRemaining: gameState.shortRestsRemaining,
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

  // Filet anti-crash générique (système léger et dnd5e confondus) — inchangé.
  const existingId = db.getAutosaveId();
  if (existingId) {
    db.updateSave(existingId, stateCopy);
    console.log("[AUTOSAVE] Sauvegarde automatique mise à jour");
  } else {
    db.createSave("Sauvegarde automatique", stateCopy, true);
    console.log("[AUTOSAVE] Première sauvegarde automatique créée");
  }

  // Synchronisation de campagne (dnd5e uniquement), en plus du filet
  // ci-dessus — pour que loadCampaign() puisse reprendre sans dépendre de `saves`.
  if (gameState.campaignId) {
    for (const [playerSlug, p] of Object.entries(gameState.players)) {
      if (!p.campaignCharacterId) continue;
      db.upsertCampaignCharacter({
        id: p.campaignCharacterId,
        campaignId: gameState.campaignId,
        playerSlug,
        name: p.name,
        class: p.classId,
        level: p.level,
        xp: p.xp,
        hpMax: p.maxHp,
        hpCurrent: p.hp,
        inventory: p.inventory,
        knownSpells: p.knownSpells,
        subclass: p.subclass,
        resources: p.resources,
        abilityScores: p.abilityScores,
        feats: p.feats || [],
        personalQuestStatus: p.personalQuestStatus,
        source: p.source,
        pendingLevelUp: gameState.pendingLevelUp[playerSlug] || null,
        preparedSpells: p.preparedSpells || [],
        expertiseSkills: p.expertiseSkills || [],
        reactionsEnabled: p.reactionsEnabled || [],
        favoredEnemies: p.favoredEnemies || [],
        bonusSavingThrowProficiencies: p.bonusSavingThrowProficiencies || [],
        knownMetamagic: p.knownMetamagic || [],
        fiendishResilienceType: p.fiendishResilienceType || null,
        spellMastery: p.spellMastery || null,
        signatureSpells: p.signatureSpells || [],
        ...campaignDeathFields(p),
      });
    }
    db.touchCampaign(gameState.campaignId);
    console.log(`[AUTOSAVE] Campagne "${gameState.campaignId}" synchronisée`);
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

// Persistance SQLite — module natif node:sqlite (Node.js >= 22.5).
// Le fichier de base de données est créé automatiquement dans data/saves.db.

const { DatabaseSync } = require("node:sqlite");
const path = require("path");
const fs = require("fs");

const DATA_DIR = path.join(__dirname, "data");
const DB_PATH = path.join(DATA_DIR, "saves.db");

// Créer le dossier data/ s'il n'existe pas encore.
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const db = new DatabaseSync(DB_PATH);

// --- Initialisation du schéma ----------------------------------------------

db.exec(`
  CREATE TABLE IF NOT EXISTS saves (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT    NOT NULL,
    is_autosave INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL,
    updated_at  TEXT    NOT NULL,
    state       TEXT    NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  -- Valeurs par défaut pour la sauvegarde automatique.
  INSERT OR IGNORE INTO settings (key, value) VALUES ('autosave_enabled',  '0');
  INSERT OR IGNORE INTO settings (key, value) VALUES ('autosave_interval', '5');

  -- Fournisseur MJ préféré de l'hôte ("anthropic" ou "ollama"), voir
  -- mj-providers/ — appliqué à gameState.mjProviderId à chaque démarrage de
  -- partie (setupPlayers()/loadCampaign()), pas seulement lu une fois.
  INSERT OR IGNORE INTO settings (key, value) VALUES ('mj_provider', 'anthropic');

  -- Campagnes D&D 5E persistantes (distinctes de saves/settings, qui restent
  -- le filet anti-crash du système léger — voir docs/adr/systemes_jeu_multiples/).
  CREATE TABLE IF NOT EXISTS campaigns (
    id             TEXT PRIMARY KEY,
    name           TEXT    NOT NULL,
    campaign_file  TEXT    NOT NULL,
    status         TEXT    NOT NULL DEFAULT 'active',
    created_at     TEXT    NOT NULL,
    last_played_at TEXT,
    -- Stock restant des marchands PNJ (phase 28, chantier marchand), JSON
    -- { [merchantId]: { [itemId]: quantiteRestante } } — seules les entrées à
    -- quantité finie sont suivies (le stock "illimité" du fichier de
    -- campagne, quantity: null, n'a jamais besoin d'être persisté puisqu'il
    -- ne change jamais). Distinct de campaign_file : le stock DÉCLARÉ reste
    -- dans le fichier de campagne (écrit à la main), seul l'ÉTAT ENTAMÉ est
    -- en base, sur le même principe que campaign_characters vs pregens.
    merchants_state TEXT,
    -- Progression dynamique du réseau de scènes (scénarios enrichis, voir
    -- docs/plans/scenarios-enrichis-scenes-pnj.md), JSON
    -- { currentSceneId, resolvedScenes: [...], pnjState: {...} } — même
    -- principe que merchants_state : le graphe de scènes/PNJ déclaré reste
    -- dans le fichier de campagne, seul l'état d'avancement est en base.
    story_state TEXT
  );

  CREATE TABLE IF NOT EXISTS campaign_characters (
    id                     TEXT PRIMARY KEY,
    campaign_id            TEXT    NOT NULL REFERENCES campaigns(id),
    player_slug            TEXT    NOT NULL,
    name                   TEXT    NOT NULL,
    class                  TEXT    NOT NULL,
    level                  INTEGER NOT NULL DEFAULT 1,
    xp                     INTEGER NOT NULL DEFAULT 0,
    hp_max                 INTEGER NOT NULL,
    hp_current             INTEGER NOT NULL,
    alive                  INTEGER NOT NULL DEFAULT 1,
    death_state            TEXT,
    inventory              TEXT    NOT NULL DEFAULT '[]',
    known_spells           TEXT    NOT NULL DEFAULT '[]',
    subclass               TEXT,
    resources              TEXT,
    ability_scores         TEXT,
    feats                  TEXT,
    invocations            TEXT,
    personal_quest_status  TEXT    NOT NULL DEFAULT 'ongoing',
    source                 TEXT    NOT NULL DEFAULT 'pregen',
    pending_level_up       TEXT,
    portrait_url           TEXT,
    skill_proficiencies    TEXT,
    updated_at             TEXT    NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_campaign_characters_campaign
    ON campaign_characters (campaign_id);
`);

// Migration légère pour les bases créées avant l'ajout du jet de sauvegarde
// contre la mort (colonnes alive/death_state) — CREATE TABLE IF NOT EXISTS ne
// rattrape pas les tables déjà existantes, donc on ajoute la colonne au besoin.
function ensureColumn(table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }
}
ensureColumn("campaign_characters", "alive", "alive INTEGER NOT NULL DEFAULT 1");
ensureColumn("campaign_characters", "death_state", "death_state TEXT");
ensureColumn("campaign_characters", "resources", "resources TEXT");
ensureColumn("campaign_characters", "ability_scores", "ability_scores TEXT");
ensureColumn("campaign_characters", "feats", "feats TEXT");
ensureColumn("campaign_characters", "invocations", "invocations TEXT");
// Éditeur de création de personnage (docs/adr/creations-et-niveaux/).
ensureColumn("campaign_characters", "portrait_url", "portrait_url TEXT");
ensureColumn("campaign_characters", "skill_proficiencies", "skill_proficiencies TEXT");
// Sorts préparés (Clerc/Druide/Paladin/Magicien) — voir docs/adr/classes/wizard.md
// chantier 1, distinct de known_spells (sorts connus/grimoire).
ensureColumn("campaign_characters", "prepared_spells", "prepared_spells TEXT");
// Expertise (Voleur/Barde) — voir docs/adr/classes/rogue.md chantier "Expertise".
ensureColumn("campaign_characters", "expertise_skills", "expertise_skills TEXT");
// Réactions activées (Voleur — Esquive expéditive, etc.) — voir docs/adr/classes/rogue.md chantier "Réactions".
ensureColumn("campaign_characters", "reactions_enabled", "reactions_enabled TEXT");
// Ennemis jurés (Rôdeur) — voir docs/adr/classes/ranger.md chantier "Ennemi juré".
ensureColumn("campaign_characters", "favored_enemies", "favored_enemies TEXT");
// Maîtrises de sauvegarde bonus (Slippery Mind, Voleur) — voir docs/adr/classes/rogue.md.
ensureColumn("campaign_characters", "bonus_saving_throw_proficiencies", "bonus_saving_throw_proficiencies TEXT");
// Métamagie connue (Ensorceleur) — voir docs/adr/classes/sorcerer.md chantier 2.
ensureColumn("campaign_characters", "known_metamagic", "known_metamagic TEXT");
// Résilience infernale (Occultiste Fiélon) — voir docs/adr/classes/warlock.md 2c.
ensureColumn("campaign_characters", "fiendish_resilience_type", "fiendish_resilience_type TEXT");
// Spell Mastery / Signature Spell (Magicien niveau 18/20) — voir docs/adr/classes/wizard.md chantiers 3/4.
ensureColumn("campaign_characters", "spell_mastery", "spell_mastery TEXT");
ensureColumn("campaign_characters", "signature_spells", "signature_spells TEXT");
// Marchands (phase 28, chantier marchand) — voir CREATE TABLE campaigns ci-dessus.
ensureColumn("campaigns", "merchants_state", "merchants_state TEXT");
// Scénarios enrichis (réseau de scènes/PNJ) — voir CREATE TABLE campaigns ci-dessus.
ensureColumn("campaigns", "story_state", "story_state TEXT");

// --- Sauvegardes -----------------------------------------------------------

function listSaves() {
  return db
    .prepare(
      `SELECT id, name, is_autosave, created_at, updated_at
       FROM saves
       ORDER BY updated_at DESC`,
    )
    .all();
}

// Crée une nouvelle sauvegarde et retourne son id.
function createSave(name, state, isAutosave = false) {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `INSERT INTO saves (name, is_autosave, created_at, updated_at, state)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(name, isAutosave ? 1 : 0, now, now, JSON.stringify(state));
  return result.lastInsertRowid;
}

// Met à jour le contenu d'une sauvegarde existante (utilisé par l'autosave).
function updateSave(id, state) {
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE saves SET state = ?, updated_at = ? WHERE id = ?`,
  ).run(JSON.stringify(state), now, id);
}

// Retourne la sauvegarde complète (avec state désérialisé), ou null.
function loadSave(id) {
  const row = db.prepare(`SELECT * FROM saves WHERE id = ?`).get(id);
  if (!row) return null;
  return { ...row, state: JSON.parse(row.state) };
}

function deleteSave(id) {
  db.prepare(`DELETE FROM saves WHERE id = ?`).run(id);
}

// Retourne l'id de la sauvegarde automatique existante, ou null.
function getAutosaveId() {
  const row = db
    .prepare(`SELECT id FROM saves WHERE is_autosave = 1 LIMIT 1`)
    .get();
  return row ? row.id : null;
}

// --- Paramètres ------------------------------------------------------------

function getSetting(key) {
  const row = db
    .prepare(`SELECT value FROM settings WHERE key = ?`)
    .get(key);
  return row ? row.value : null;
}

function setSetting(key, value) {
  db.prepare(
    `INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)`,
  ).run(key, String(value));
}

function getAutosaveConfig() {
  return {
    enabled: getSetting("autosave_enabled") === "1",
    intervalMinutes: parseInt(getSetting("autosave_interval") || "5", 10),
  };
}

function setAutosaveConfig(enabled, intervalMinutes) {
  setSetting("autosave_enabled", enabled ? "1" : "0");
  setSetting("autosave_interval", String(intervalMinutes));
}

// --- Campagnes ---------------------------------------------------------

function createCampaign(id, name, campaignFile) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO campaigns (id, name, campaign_file, status, created_at, last_played_at)
     VALUES (?, ?, ?, 'active', ?, NULL)`,
  ).run(id, name, campaignFile, now);
}

function getCampaign(id) {
  return db.prepare(`SELECT * FROM campaigns WHERE id = ?`).get(id) || null;
}

function listCampaigns() {
  return db
    .prepare(`SELECT * FROM campaigns ORDER BY last_played_at DESC, created_at DESC`)
    .all();
}

// Met à jour last_played_at (appelé par performAutosave et par loadCampaign()).
function touchCampaign(id) {
  db.prepare(`UPDATE campaigns SET last_played_at = ? WHERE id = ?`).run(
    new Date().toISOString(),
    id,
  );
}

// Stock restant des marchands d'une campagne (voir merchants_state ci-dessus)
// — {} si aucune vente n'a encore eu lieu (colonne NULL).
function getMerchantsState(campaignId) {
  const row = db.prepare(`SELECT merchants_state FROM campaigns WHERE id = ?`).get(campaignId);
  return row?.merchants_state ? JSON.parse(row.merchants_state) : {};
}

function setMerchantsState(campaignId, state) {
  db.prepare(`UPDATE campaigns SET merchants_state = ? WHERE id = ?`).run(JSON.stringify(state), campaignId);
}

// Progression du réseau de scènes/PNJ d'une campagne (scénarios enrichis,
// voir story_state ci-dessus) — null si aucun scénario de la campagne n'a
// encore de `scenes` (colonne NULL), à distinguer par l'appelant de "aucune
// scène encore résolue" (objet avec resolvedScenes: []).
function getCampaignStoryState(campaignId) {
  const row = db.prepare(`SELECT story_state FROM campaigns WHERE id = ?`).get(campaignId);
  return row?.story_state ? JSON.parse(row.story_state) : null;
}

function updateCampaignStoryState(campaignId, state) {
  db.prepare(`UPDATE campaigns SET story_state = ? WHERE id = ?`).run(JSON.stringify(state), campaignId);
}

// Supprime définitivement une campagne et ses personnages — utilisé pour
// abandonner une campagne et libérer son fichier campaigns/<id>.js pour une
// nouvelle instance (voir DELETE /admin/campaigns/:id, server.js). Ordre
// enfants-puis-parent par hygiène ; node:sqlite (DatabaseSync) n'active pas
// PRAGMA foreign_keys ici, donc ce n'est pas strictement requis aujourd'hui.
function deleteCampaign(id) {
  db.prepare(`DELETE FROM campaign_characters WHERE campaign_id = ?`).run(id);
  db.prepare(`DELETE FROM campaigns WHERE id = ?`).run(id);
}

// --- Personnages de campagne --------------------------------------------

function deserializeCharacterRow(row) {
  return {
    ...row,
    alive: row.alive === null || row.alive === undefined ? undefined : !!row.alive,
    deathState: row.death_state ? JSON.parse(row.death_state) : null,
    inventory: JSON.parse(row.inventory || "[]"),
    knownSpells: JSON.parse(row.known_spells || "[]"),
    resources: JSON.parse(row.resources || "{}"),
    abilityScores: row.ability_scores ? JSON.parse(row.ability_scores) : null,
    feats: JSON.parse(row.feats || "[]"),
    invocations: JSON.parse(row.invocations || "[]"),
    pendingLevelUp: row.pending_level_up ? JSON.parse(row.pending_level_up) : null,
    portraitUrl: row.portrait_url || null,
    skillProficiencies: JSON.parse(row.skill_proficiencies || "[]"),
    preparedSpells: JSON.parse(row.prepared_spells || "[]"),
    expertiseSkills: JSON.parse(row.expertise_skills || "[]"),
    reactionsEnabled: JSON.parse(row.reactions_enabled || "[]"),
    favoredEnemies: JSON.parse(row.favored_enemies || "[]"),
    bonusSavingThrowProficiencies: JSON.parse(row.bonus_saving_throw_proficiencies || "[]"),
    knownMetamagic: JSON.parse(row.known_metamagic || "[]"),
    fiendishResilienceType: row.fiendish_resilience_type || null,
    spellMastery: row.spell_mastery ? JSON.parse(row.spell_mastery) : null,
    signatureSpells: JSON.parse(row.signature_spells || "[]"),
  };
}

function listCampaignCharacters(campaignId) {
  return db
    .prepare(`SELECT * FROM campaign_characters WHERE campaign_id = ?`)
    .all(campaignId)
    .map(deserializeCharacterRow);
}

function getCampaignCharacter(id) {
  const row = db.prepare(`SELECT * FROM campaign_characters WHERE id = ?`).get(id);
  return row ? deserializeCharacterRow(row) : null;
}

// Crée ou remplace intégralement la ligne d'un personnage de campagne (même
// logique qu'updateSave : on réécrit tout l'état plutôt que des colonnes
// individuelles, plus simple et suffisant vu la fréquence des écritures —
// autosave périodique + montée de niveau).
function upsertCampaignCharacter(c) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO campaign_characters
      (id, campaign_id, player_slug, name, class, level, xp, hp_max, hp_current,
       alive, death_state, inventory, known_spells, subclass, resources, ability_scores, feats, invocations, personal_quest_status, source,
       pending_level_up, portrait_url, skill_proficiencies, prepared_spells, expertise_skills, reactions_enabled, favored_enemies, bonus_saving_throw_proficiencies, known_metamagic, fiendish_resilience_type, spell_mastery, signature_spells, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       player_slug = excluded.player_slug, name = excluded.name, class = excluded.class,
       level = excluded.level, xp = excluded.xp, hp_max = excluded.hp_max,
       hp_current = excluded.hp_current, alive = excluded.alive, death_state = excluded.death_state,
       inventory = excluded.inventory,
       known_spells = excluded.known_spells, subclass = excluded.subclass, resources = excluded.resources,
       ability_scores = excluded.ability_scores, feats = excluded.feats, invocations = excluded.invocations,
       personal_quest_status = excluded.personal_quest_status, source = excluded.source,
       pending_level_up = excluded.pending_level_up, portrait_url = excluded.portrait_url,
       skill_proficiencies = excluded.skill_proficiencies, prepared_spells = excluded.prepared_spells,
       expertise_skills = excluded.expertise_skills, reactions_enabled = excluded.reactions_enabled,
       favored_enemies = excluded.favored_enemies,
       bonus_saving_throw_proficiencies = excluded.bonus_saving_throw_proficiencies,
       known_metamagic = excluded.known_metamagic,
       fiendish_resilience_type = excluded.fiendish_resilience_type,
       spell_mastery = excluded.spell_mastery,
       signature_spells = excluded.signature_spells,
       updated_at = excluded.updated_at`,
  ).run(
    c.id,
    c.campaignId,
    c.playerSlug,
    c.name,
    c.class,
    c.level,
    c.xp,
    c.hpMax,
    c.hpCurrent,
    c.alive === false ? 0 : 1,
    c.deathState ? JSON.stringify(c.deathState) : null,
    JSON.stringify(c.inventory || []),
    JSON.stringify(c.knownSpells || []),
    c.subclass || null,
    JSON.stringify(c.resources || {}),
    c.abilityScores ? JSON.stringify(c.abilityScores) : null,
    JSON.stringify(c.feats || []),
    JSON.stringify(c.invocations || []),
    c.personalQuestStatus || "ongoing",
    c.source || "pregen",
    c.pendingLevelUp ? JSON.stringify(c.pendingLevelUp) : null,
    c.portraitUrl || null,
    JSON.stringify(c.skillProficiencies || []),
    JSON.stringify(c.preparedSpells || []),
    JSON.stringify(c.expertiseSkills || []),
    JSON.stringify(c.reactionsEnabled || []),
    JSON.stringify(c.favoredEnemies || []),
    JSON.stringify(c.bonusSavingThrowProficiencies || []),
    JSON.stringify(c.knownMetamagic || []),
    c.fiendishResilienceType || null,
    c.spellMastery ? JSON.stringify(c.spellMastery) : null,
    JSON.stringify(c.signatureSpells || []),
    now,
  );
}

module.exports = {
  listSaves,
  createSave,
  updateSave,
  loadSave,
  deleteSave,
  getAutosaveId,
  getSetting,
  setSetting,
  getAutosaveConfig,
  setAutosaveConfig,
  createCampaign,
  getCampaign,
  listCampaigns,
  touchCampaign,
  getMerchantsState,
  setMerchantsState,
  getCampaignStoryState,
  updateCampaignStoryState,
  deleteCampaign,
  listCampaignCharacters,
  getCampaignCharacter,
  upsertCampaignCharacter,
};

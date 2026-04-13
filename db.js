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
`);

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

module.exports = {
  listSaves,
  createSave,
  updateSave,
  loadSave,
  deleteSave,
  getAutosaveId,
  getAutosaveConfig,
  setAutosaveConfig,
};

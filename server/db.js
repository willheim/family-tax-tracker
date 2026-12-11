import Database from 'better-sqlite3';
import { config } from './config.js';

export const db = new Database(config.dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  year INTEGER NOT NULL,
  date TEXT,                    -- YYYY-MM-DD
  person TEXT NOT NULL,         -- person id
  category TEXT NOT NULL,       -- car | medical | dental | optometry | phone | tuition
  subtype TEXT,                 -- car: Fuel, Maintenance, Lease, Insurance, Parking, Licence, Interest, Other
  vendor TEXT,
  detail TEXT,
  amount REAL NOT NULL DEFAULT 0,
  tax REAL,
  insurance_paid REAL NOT NULL DEFAULT 0,
  months_full INTEGER,          -- tuition
  months_part INTEGER,          -- tuition
  transfer_to TEXT,             -- tuition: person id for unused credit
  file TEXT,                    -- stored file name under files/
  file_mime TEXT,
  file_name TEXT,
  needs_review INTEGER NOT NULL DEFAULT 0,
  read_status TEXT,             -- null | pending | done | failed
  client_id TEXT UNIQUE,        -- de-duplicates offline uploads
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS expenses_year ON expenses(year, deleted_at);

CREATE TABLE IF NOT EXISTS odometer (
  year INTEGER NOT NULL,
  kind TEXT NOT NULL,           -- start | end | check
  km INTEGER,
  taken_on TEXT,
  file TEXT, file_mime TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (year, kind)
);

CREATE TABLE IF NOT EXISTS places (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  address TEXT,
  lat REAL, lon REAL,
  km_from_home REAL,
  work INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0
);

-- Driving distance cache between two places ('home' or a place id), one direction.
CREATE TABLE IF NOT EXISTS legs (
  from_id TEXT NOT NULL, to_id TEXT NOT NULL,
  km REAL NOT NULL,
  source TEXT NOT NULL,         -- map | estimate | manual
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (from_id, to_id)
);

-- One row per driving day: ordered stops (place ids).
CREATE TABLE IF NOT EXISTS days (
  date TEXT PRIMARY KEY,        -- YYYY-MM-DD
  stops TEXT NOT NULL DEFAULT '[]',
  end_home INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS trips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  name TEXT NOT NULL,
  reason TEXT,
  km REAL NOT NULL,
  work INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS push_subs (
  endpoint TEXT PRIMARY KEY,
  sub TEXT NOT NULL,
  label TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sent_reminders (key TEXT PRIMARY KEY, sent_at TEXT NOT NULL DEFAULT (datetime('now')));
`);

const DEFAULTS = {
  people: [
    { id: 'mom', name: 'Mom' },
    { id: 'dad', name: 'Dad' },
    { id: 'daughter', name: 'Daughter' },
    { id: 'son', name: 'Son' }
  ],
  driver: 'mom',                 // whose car and T777
  home: { address: '', lat: null, lon: null },
  car: { description: '', listPrice: null, leaseStart: '', monthlyLease: null },
  phone: {},                     // { [year]: { pct, basis } }
  allowance: {},                 // { [year]: 'text from annual summary' }
  t2200: {},                     // { [year]: true }
  remindersOn: true
};

export function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? JSON.parse(row.value) : structuredClone(DEFAULTS[key]);
}
export function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}
export function allSettings() {
  const out = {};
  for (const k of Object.keys(DEFAULTS)) out[k] = getSetting(k);
  return out;
}
export const SETTING_KEYS = Object.keys(DEFAULTS);

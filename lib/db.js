// SQLite storage: lookup cache, brand→owner aliases, and stored research.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export function openDb(dataDir) {
  let db;
  if (dataDir === ':memory:') {
    db = new DatabaseSync(':memory:');
  } else {
    mkdirSync(dataDir, { recursive: true });
    db = new DatabaseSync(join(dataDir, 'scanner.sqlite'));
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS cache (
      key TEXT PRIMARY KEY, json TEXT NOT NULL, fetched_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS alias (
      brand_norm TEXT PRIMARY KEY, brand TEXT NOT NULL, research_key TEXT NOT NULL,
      source TEXT NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS research (
      key TEXT PRIMARY KEY, brand TEXT, owner_name TEXT, status TEXT NOT NULL,
      result_json TEXT, error TEXT, model TEXT, moved_to TEXT,
      started_at INTEGER, finished_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS usage (
      day TEXT PRIMARY KEY, research_runs INTEGER NOT NULL DEFAULT 0
    );
  `);
  return db;
}

export function cacheGet(db, key, maxAgeMs) {
  const row = db.prepare('SELECT json, fetched_at FROM cache WHERE key = ?').get(key);
  if (!row) return null;
  if (Date.now() - row.fetched_at > maxAgeMs) return null;
  return JSON.parse(row.json);
}

export function cacheSet(db, key, value) {
  db.prepare(
    'INSERT INTO cache (key, json, fetched_at) VALUES (?, ?, ?) ' +
    'ON CONFLICT(key) DO UPDATE SET json = excluded.json, fetched_at = excluded.fetched_at'
  ).run(key, JSON.stringify(value), Date.now());
}

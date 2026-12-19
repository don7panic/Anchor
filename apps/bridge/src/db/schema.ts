import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";

export const SCHEMA_USER_VERSION = 1;

export const SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS research_sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  ticker TEXT,
  status TEXT NOT NULL CHECK(status IN ('IDLE','RUNNING','PAUSED_QUOTA','INTERRUPTED','COMPLETED','FAILED')),
  preferred_agent TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS event_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_event_log_session_seq
  ON event_log (session_id, seq);

CREATE TABLE IF NOT EXISTS evidence_records (
  evidence_id TEXT NOT NULL,
  session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('data','compute','data_gap')),
  source TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT,
  as_of TEXT NOT NULL,
  summary TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (session_id, evidence_id)
);

CREATE TABLE IF NOT EXISTS report_snapshots (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
  schema_version INTEGER NOT NULL,
  bundle_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;

export function initDatabase(dbPath: string): Database.Database {
  if (dbPath !== ":memory:" && !dbPath.startsWith("file:")) {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  db.pragma("foreign_keys = ON");
  db.pragma(`user_version = ${SCHEMA_USER_VERSION}`);
  db.exec(SCHEMA_DDL);
  return db;
}

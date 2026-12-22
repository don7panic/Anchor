import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";

export const SCHEMA_USER_VERSION = 5;

const SESSION_TURNS_DDL = `
CREATE TABLE IF NOT EXISTS session_turns (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
  turn_index INTEGER NOT NULL,
  prompt TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('auto','plan')),
  agent_id TEXT NOT NULL,
  skill_id TEXT,
  approved_plan_turn_id TEXT REFERENCES session_turns(id) ON DELETE SET NULL,
  requested_config TEXT,
  actual_config TEXT,
  status TEXT NOT NULL CHECK(status IN ('RUNNING','COMPLETED','PAUSED_QUOTA','INTERRUPTED','FAILED')),
  report_snapshot_id TEXT REFERENCES report_snapshots(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  completed_at TEXT,
  UNIQUE(session_id, turn_index)
);

CREATE INDEX IF NOT EXISTS idx_session_turns_session_idx
  ON session_turns (session_id, turn_index);
`;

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
  kind TEXT NOT NULL CHECK(kind IN ('data','compute','data_gap','agent_report')),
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

CREATE TABLE IF NOT EXISTS clarification_sets (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
  turn_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('created','pending','answered')),
  created_at TEXT NOT NULL,
  expires_at TEXT,
  answered_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_clarification_sets_session_status
  ON clarification_sets (session_id, status);
${SESSION_TURNS_DDL}`;

function migrateV1ToV2(db: Database.Database): void {
  db.pragma("foreign_keys = OFF");
  try {
    const migrate = db.transaction(() => {
      db.exec(`
        CREATE TABLE evidence_records_v2 (
          evidence_id TEXT NOT NULL,
          session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK(kind IN ('data','compute','data_gap','agent_report')),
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

        INSERT INTO evidence_records_v2 (
          evidence_id, session_id, kind, source, title, url, as_of,
          summary, payload_json, content_hash, created_at
        )
        SELECT
          evidence_id, session_id, kind, source, title, url, as_of,
          summary, payload_json, content_hash, created_at
        FROM evidence_records;

        DROP TABLE evidence_records;
        ALTER TABLE evidence_records_v2 RENAME TO evidence_records;
        ${SESSION_TURNS_DDL}
      `);
      db.pragma("user_version = 4");
    });
    migrate();
  } finally {
    db.pragma("foreign_keys = ON");
  }
}

export function initDatabase(dbPath: string): Database.Database {
  if (dbPath !== ":memory:" && !dbPath.startsWith("file:")) {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const db = new Database(dbPath);
  try {
    db.pragma("journal_mode = WAL");
    db.pragma("busy_timeout = 5000");

    const currentVersion = Number(db.pragma("user_version", { simple: true }) ?? 0);

    if (currentVersion === 0) {
      db.pragma("foreign_keys = ON");
      db.exec(SCHEMA_DDL);
      db.pragma("user_version = 5");
    } else if (currentVersion === 1) {
      migrateV1ToV2(db);
    } else if (
      currentVersion === 2 ||
      currentVersion === 3 ||
      currentVersion === 4 ||
      currentVersion === SCHEMA_USER_VERSION
    ) {
      db.pragma("foreign_keys = ON");
      db.exec(SCHEMA_DDL);
    } else {
      throw new Error(
        `Unsupported database schema user_version ${currentVersion} (expected <= ${SCHEMA_USER_VERSION})`,
      );
    }

    const turnColumns = db.prepare("PRAGMA table_info(session_turns)").all() as Array<{
      name: string;
    }>;
    const columnNames = new Set(turnColumns.map((column) => column.name));
    db.transaction(() => {
      if (!columnNames.has("requested_config")) {
        db.exec("ALTER TABLE session_turns ADD COLUMN requested_config TEXT");
      }
      if (!columnNames.has("actual_config")) {
        db.exec("ALTER TABLE session_turns ADD COLUMN actual_config TEXT");
      }
      if (!columnNames.has("approved_plan_turn_id")) {
        db.exec(
          "ALTER TABLE session_turns ADD COLUMN approved_plan_turn_id TEXT REFERENCES session_turns(id) ON DELETE SET NULL",
        );
      }
      db.exec(
        "CREATE TABLE IF NOT EXISTS product_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
      );
      db.pragma("user_version = 5");
    })();
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

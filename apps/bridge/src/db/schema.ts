import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";

export const SCHEMA_USER_VERSION = 7;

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
  plain_language INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK(status IN ('RUNNING','AWAITING_CLARIFICATION','COMPLETED','PAUSED_QUOTA','INTERRUPTED','FAILED')),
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
  status TEXT NOT NULL CHECK(status IN ('IDLE','RUNNING','AWAITING_CLARIFICATION','PAUSED_QUOTA','INTERRUPTED','COMPLETED','FAILED')),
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
  status TEXT NOT NULL CHECK(status IN ('created','pending','answered','cancelled')),
  created_at TEXT NOT NULL,
  expires_at TEXT,
  answered_at TEXT,
  answers_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_clarification_sets_session_status
  ON clarification_sets (session_id, status);
${SESSION_TURNS_DDL}
CREATE TABLE IF NOT EXISTS theses (
  id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  name TEXT,
  rating TEXT NOT NULL CHECK(rating IN ('buy','hold','avoid','neutral')),
  core_claim TEXT NOT NULL,
  assumptions_json TEXT NOT NULL DEFAULT '[]',
  kill_criteria_json TEXT NOT NULL DEFAULT '[]',
  baseline_price REAL,
  baseline_currency TEXT,
  baseline_at TEXT,
  source_session_id TEXT REFERENCES research_sessions(id) ON DELETE SET NULL,
  source_turn_id TEXT REFERENCES session_turns(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','archived')),
  review_outcome TEXT CHECK(review_outcome IS NULL OR review_outcome IN ('right_logic_profit','lucky_profit','wrong_logic_loss','discipline_breach')),
  review_note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_theses_status_updated
  ON theses (status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_theses_symbol_status_updated
  ON theses (symbol, status, updated_at DESC);`;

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

function migrateV5ToV6(db: Database.Database): void {
  db.pragma("foreign_keys = OFF");
  try {
    const clarificationColumns = db
      .prepare("PRAGMA table_info(clarification_sets)")
      .all() as Array<{
      name: string;
    }>;
    const hasAnswersJson = clarificationColumns.some((column) => column.name === "answers_json");

    const migrate = db.transaction(() => {
      db.exec(`
        CREATE TABLE research_sessions_v6 (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          ticker TEXT,
          status TEXT NOT NULL CHECK(status IN ('IDLE','RUNNING','AWAITING_CLARIFICATION','PAUSED_QUOTA','INTERRUPTED','COMPLETED','FAILED')),
          preferred_agent TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        INSERT INTO research_sessions_v6 (
          id, title, ticker, status, preferred_agent, created_at, updated_at
        )
        SELECT
          id, title, ticker, status, preferred_agent, created_at, updated_at
        FROM research_sessions;

        DROP TABLE research_sessions;
        ALTER TABLE research_sessions_v6 RENAME TO research_sessions;

        CREATE TABLE session_turns_v6 (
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
          plain_language INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL CHECK(status IN ('RUNNING','AWAITING_CLARIFICATION','COMPLETED','PAUSED_QUOTA','INTERRUPTED','FAILED')),
          report_snapshot_id TEXT REFERENCES report_snapshots(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL,
          completed_at TEXT,
          UNIQUE(session_id, turn_index)
        );

        INSERT INTO session_turns_v6 (
          id, session_id, turn_index, prompt, mode, agent_id, skill_id,
          approved_plan_turn_id, requested_config, actual_config, plain_language, status,
          report_snapshot_id, created_at, completed_at
        )
        SELECT
          id, session_id, turn_index, prompt, mode, agent_id, skill_id,
          approved_plan_turn_id, requested_config, actual_config, plain_language, status,
          report_snapshot_id, created_at, completed_at
        FROM session_turns;

        DROP TABLE session_turns;
        ALTER TABLE session_turns_v6 RENAME TO session_turns;

        CREATE INDEX IF NOT EXISTS idx_session_turns_session_idx
          ON session_turns (session_id, turn_index);

        CREATE TABLE clarification_sets_v6 (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
          turn_id TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('created','pending','answered','cancelled')),
          created_at TEXT NOT NULL,
          expires_at TEXT,
          answered_at TEXT,
          answers_json TEXT
        );

        INSERT INTO clarification_sets_v6 (
          id, session_id, turn_id, payload_json, status,
          created_at, expires_at, answered_at, answers_json
        )
        SELECT
          id, session_id, turn_id, payload_json, status,
          created_at, expires_at, answered_at, ${hasAnswersJson ? "answers_json" : "NULL"}
        FROM clarification_sets;

        DROP TABLE clarification_sets;
        ALTER TABLE clarification_sets_v6 RENAME TO clarification_sets;

        CREATE INDEX IF NOT EXISTS idx_clarification_sets_session_status
          ON clarification_sets (session_id, status);
      `);
      db.pragma("user_version = 6");
    });
    migrate();
  } finally {
    db.pragma("foreign_keys = ON");
  }

  const fkViolations = db.pragma("foreign_key_check") as unknown[];
  if (fkViolations.length > 0) {
    throw new Error(`Foreign key check failed after v6 migration: ${JSON.stringify(fkViolations)}`);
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
      db.exec(
        "CREATE TABLE IF NOT EXISTS product_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
      );
      db.pragma(`user_version = ${SCHEMA_USER_VERSION}`);
    } else if (currentVersion === 1) {
      migrateV1ToV2(db);
      db.pragma("foreign_keys = ON");
      db.exec(SCHEMA_DDL);
    } else if (currentVersion >= 2 && currentVersion <= SCHEMA_USER_VERSION) {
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
      if (!columnNames.has("plain_language")) {
        db.exec("ALTER TABLE session_turns ADD COLUMN plain_language INTEGER NOT NULL DEFAULT 0");
      }
      db.exec(
        "CREATE TABLE IF NOT EXISTS product_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
      );
    })();

    if (currentVersion > 0 && currentVersion < 6) {
      migrateV5ToV6(db);
    }
    if (currentVersion > 0 && currentVersion < SCHEMA_USER_VERSION) {
      db.pragma(`user_version = ${SCHEMA_USER_VERSION}`);
      const fkViolations = db.pragma("foreign_key_check") as unknown[];
      if (fkViolations.length > 0) {
        throw new Error(
          `Foreign key check failed after v7 migration: ${JSON.stringify(fkViolations)}`,
        );
      }
    }

    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

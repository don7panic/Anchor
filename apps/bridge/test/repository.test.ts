import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type ClarificationSet,
  EVIDENCE_ID_REGEX,
  type ReportBundle,
  sessionTurnSchema,
} from "@anchor/shared";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { AnchorRepository, canonicalJson, computeEvidenceHash } from "../src/db/repository.js";
import { SCHEMA_USER_VERSION, initDatabase } from "../src/db/schema.js";

const tempDirs: string[] = [];

function createTempDbPath(filename = "anchor.db"): string {
  const dir = mkdtempSync(join(tmpdir(), "anchor-repo-test-"));
  tempDirs.push(dir);
  return join(dir, "nested", filename);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("SQLite schema & AnchorRepository (TC-DB-01..04)", () => {
  it("TC-DB-01: initializes temp file DB with required PRAGMAs and idempotent schema", () => {
    const dbPath = createTempDbPath();

    const db1 = initDatabase(dbPath);
    expect(db1.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(db1.pragma("busy_timeout", { simple: true })).toBe(5000);
    expect(db1.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(db1.pragma("user_version", { simple: true })).toBe(SCHEMA_USER_VERSION);

    const tables = (
      db1
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as Array<{ name: string }>
    )
      .map((row) => row.name)
      .sort();

    expect(SCHEMA_USER_VERSION).toBe(7);
    expect(tables).toEqual(
      [
        "evidence_records",
        "event_log",
        "product_settings",
        "report_snapshots",
        "research_sessions",
        "session_turns",
        "clarification_sets",
        "theses",
      ].sort(),
    );

    const indexes = (
      db1
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('idx_event_log_session_seq', 'idx_session_turns_session_idx', 'idx_clarification_sets_session_status', 'idx_theses_status_updated', 'idx_theses_symbol_status_updated')",
        )
        .all() as Array<{ name: string }>
    )
      .map((row) => row.name)
      .sort();
    expect(indexes).toEqual([
      "idx_clarification_sets_session_status",
      "idx_event_log_session_seq",
      "idx_session_turns_session_idx",
      "idx_theses_status_updated",
      "idx_theses_symbol_status_updated",
    ]);

    const repo1 = new AnchorRepository(db1);
    const session = repo1.createSession({
      id: "config-persistence-session",
      title: "Config persistence",
      preferredAgent: "agy",
    });
    const turn = repo1.createTurn({
      id: "config-persistence-turn",
      sessionId: session.id,
      prompt: "Persist configuration",
      agentId: "agy",
    });
    repo1.setTurnConfig(turn.id, { modelId: "requested-model", effortId: "medium" });
    repo1.confirmTurnConfig(turn.id, { modelId: "actual-model", effortId: "high" });
    repo1.setEngineEnabled("agy", true);
    repo1.setPreference({ agentId: "agy", modelId: "requested-model", effortId: "medium" });
    repo1.close();

    // Second initialization on the same file must succeed idempotently and preserve data
    const db2 = initDatabase(dbPath);
    try {
      expect(db2.pragma("journal_mode", { simple: true })).toBe("wal");
      expect(db2.pragma("busy_timeout", { simple: true })).toBe(5000);
      expect(db2.pragma("foreign_keys", { simple: true })).toBe(1);
      expect(db2.pragma("user_version", { simple: true })).toBe(SCHEMA_USER_VERSION);

      const repo2 = new AnchorRepository(db2);
      expect(repo2.getTurn(turn.id)?.requestedConfig).toEqual({
        modelId: "requested-model",
        effortId: "medium",
      });
      expect(repo2.getTurn(turn.id)?.actualConfig).toEqual({
        modelId: "actual-model",
        effortId: "high",
      });
      expect(repo2.getTurn(turn.id)?.id).toBe(turn.id);
      expect(repo2.isEngineEnabled("agy")).toBe(true);
      expect(repo2.getPreference()).toEqual({
        agentId: "agy",
        modelId: "requested-model",
        effortId: "medium",
      });
    } finally {
      db2.close();
    }
  });

  it("TC-DB-02: mints deterministic ev_<8hex>, deduplicates within session, and isolates across sessions", () => {
    const repo = new AnchorRepository(createTempDbPath());
    try {
      const s1 = repo.createSession({ id: "S1", title: "AAPL Analysis", preferredAgent: "agy" });
      const s2 = repo.createSession({ id: "S2", title: "AAPL Peer", preferredAgent: "codex" });

      const first = repo.recordEvidence({
        sessionId: s1.id,
        kind: "data",
        source: "yahoo_quote",
        title: "AAPL Quote",
        url: "https://finance.yahoo.com/quote/AAPL",
        asOf: "2026-12-19T10:00:00Z",
        summary: "AAPL spot quote",
        rawPayload: { b: 2, a: 1, nested: { y: true, x: [3, 2, 1] } },
        createdAt: "2026-12-19T10:00:01Z",
      });

      const duplicate = repo.recordEvidence({
        sessionId: s1.id,
        kind: "data",
        source: "yahoo_quote",
        title: "AAPL Quote Duplicate",
        asOf: "2026-12-19T10:05:00Z",
        summary: "Should be ignored by PK deduplication",
        rawPayload: { nested: { x: [3, 2, 1], y: true }, a: 1, b: 2 },
        createdAt: "2026-12-19T10:05:01Z",
      });

      expect(EVIDENCE_ID_REGEX.test(first.evidenceId)).toBe(true);
      expect(duplicate.evidenceId).toBe(first.evidenceId);
      expect(duplicate.contentHash).toBe(first.contentHash);
      expect(duplicate.createdAt).toBe("2026-12-19T10:00:01Z");
      expect(duplicate.title).toBe("AAPL Quote");
      expect(repo.listEvidence(s1.id)).toHaveLength(1);

      const s2Record = repo.recordEvidence({
        sessionId: s2.id,
        kind: "data",
        source: "yahoo_quote",
        title: "AAPL Quote in S2",
        asOf: "2026-12-19T10:00:00Z",
        summary: "Same payload, different session",
        rawPayload: { a: 1, b: 2, nested: { x: [3, 2, 1], y: true } },
      });

      expect(EVIDENCE_ID_REGEX.test(s2Record.evidenceId)).toBe(true);
      expect(s2Record.evidenceId).not.toBe(first.evidenceId);
      expect(repo.getEvidence(s2.id, first.evidenceId)).toBeNull();

      // Verify compute & data_gap kinds and undefined payload handling
      const computeRec = repo.recordEvidence({
        sessionId: s1.id,
        kind: "compute",
        source: "quant_risk",
        title: "AAPL Risk Metrics",
        asOf: "2026-12-19T10:01:00Z",
        summary: "Sharpe 1.42",
        rawPayload: { sharpe: 1.42, maxDrawdown: -0.18 },
      });
      const gapRec = repo.recordEvidence({
        sessionId: s1.id,
        kind: "data_gap",
        source: "sec_filings",
        title: "SEC EDGAR 429",
        asOf: "2026-12-19T10:02:00Z",
        summary: "Rate limited by SEC EDGAR",
        rawPayload: undefined,
      });

      expect(computeRec.kind).toBe("compute");
      expect(gapRec.kind).toBe("data_gap");
      expect(gapRec.rawPayload).toBeNull();
      expect(gapRec.url).toBeNull();
      expect(repo.listEvidence(s1.id)).toHaveLength(3);
    } finally {
      repo.close();
    }
  });

  it("TC-DB-03: reconciles zombie RUNNING sessions to INTERRUPTED on startup", () => {
    const repo = new AnchorRepository(":memory:");
    try {
      const baseTime = "2026-12-19T08:00:00Z";
      repo.createSession({
        id: "r1",
        title: "Running 1",
        status: "RUNNING",
        preferredAgent: "agy",
        createdAt: baseTime,
        updatedAt: baseTime,
      });
      repo.createSession({
        id: "r2",
        title: "Running 2",
        status: "RUNNING",
        preferredAgent: "codex",
        createdAt: baseTime,
        updatedAt: baseTime,
      });
      repo.createSession({
        id: "c1",
        title: "Completed",
        status: "COMPLETED",
        preferredAgent: "agy",
        createdAt: baseTime,
        updatedAt: baseTime,
      });
      repo.createSession({
        id: "p1",
        title: "Paused Quota",
        status: "PAUSED_QUOTA",
        preferredAgent: "agy",
        createdAt: baseTime,
        updatedAt: baseTime,
      });
      repo.createSession({
        id: "i1",
        title: "Idle",
        status: "IDLE",
        preferredAgent: "agy",
        createdAt: baseTime,
        updatedAt: baseTime,
      });

      const reconcileTime = "2026-12-19T09:30:00Z";
      const affected = repo.reconcileInterruptedSessions(reconcileTime);
      expect(affected).toBe(2);

      expect(repo.getSession("r1")?.status).toBe("INTERRUPTED");
      expect(repo.getSession("r1")?.updatedAt).toBe(reconcileTime);
      expect(repo.getSession("r2")?.status).toBe("INTERRUPTED");
      expect(repo.getSession("r2")?.updatedAt).toBe(reconcileTime);

      expect(repo.getSession("c1")?.status).toBe("COMPLETED");
      expect(repo.getSession("c1")?.updatedAt).toBe(baseTime);
      expect(repo.getSession("p1")?.status).toBe("PAUSED_QUOTA");
      expect(repo.getSession("i1")?.status).toBe("IDLE");

      // Re-running reconciliation with default timestamp affects 0 rows
      expect(repo.reconcileInterruptedSessions()).toBe(0);
    } finally {
      repo.close();
    }
  });

  it("TC-DB-04: appends sequential events, replays after lastSeq, and cascades delete across all tables", () => {
    const repo = new AnchorRepository(createTempDbPath());
    try {
      const s1 = repo.createSession({ id: "S1", title: "Cascade Test", preferredAgent: "agy" });

      const appendedSeqs: number[] = [];
      for (let i = 1; i <= 5; i += 1) {
        const ev = repo.appendEvent({
          sessionId: s1.id,
          type: "agent.delta",
          text: `chunk-${i}`,
          stream: "message",
        });
        appendedSeqs.push(ev.seq);
      }
      expect(appendedSeqs).toEqual([1, 2, 3, 4, 5]);

      const replayed = repo.listEventsAfter(s1.id, 2);
      expect(replayed.map((e) => e.seq)).toEqual([3, 4, 5]);
      expect(replayed.every((e) => e.type === "agent.delta" && e.sessionId === s1.id)).toBe(true);

      // Default lastSeq = 0 returns all 5 events
      expect(repo.listEventsAfter(s1.id)).toHaveLength(5);

      const ev1 = repo.recordEvidence({
        sessionId: s1.id,
        kind: "data",
        source: "yahoo_quote",
        title: "Quote",
        asOf: "2026-12-19T10:00:00Z",
        summary: "Quote",
        rawPayload: { price: 210 },
      });
      const ev2 = repo.recordEvidence({
        sessionId: s1.id,
        kind: "compute",
        source: "quant_dcf",
        title: "DCF",
        asOf: "2026-12-19T10:01:00Z",
        summary: "DCF",
        rawPayload: { fairValue: 230 },
      });

      const bundle: ReportBundle = {
        schemaVersion: 1,
        sessionId: s1.id,
        title: "AAPL Report",
        markdown: `Fair value is 230 [${ev2.evidenceId}] vs spot 210 [${ev1.evidenceId}].`,
        frozenEvidence: [ev1, ev2],
        audit: {
          validCitations: [ev2.evidenceId, ev1.evidenceId],
          missingCitations: [],
          unusedEvidenceIds: [],
        },
        generatedAt: "2026-12-19T10:02:00Z",
      };
      const snap = repo.saveReportSnapshot(s1.id, bundle);
      const turn = repo.createTurn({
        sessionId: s1.id,
        prompt: "Analyze AAPL",
        agentId: "agy",
      });
      repo.updateTurnStatus(turn.id, "COMPLETED", { reportSnapshotId: snap.id });

      expect(repo.listEvidence(s1.id)).toHaveLength(2);
      expect(repo.getLatestReportSnapshot(s1.id)).not.toBeNull();
      expect(repo.listTurns(s1.id)).toHaveLength(1);

      expect(repo.deleteSession(s1.id)).toBe(true);
      expect(repo.deleteSession(s1.id)).toBe(false);
      expect(repo.getSession(s1.id)).toBeNull();

      const eventCount = repo.db
        .prepare("SELECT COUNT(*) AS cnt FROM event_log WHERE session_id = ?")
        .get(s1.id) as { cnt: number };
      const evidenceCount = repo.db
        .prepare("SELECT COUNT(*) AS cnt FROM evidence_records WHERE session_id = ?")
        .get(s1.id) as { cnt: number };
      const snapshotCount = repo.db
        .prepare("SELECT COUNT(*) AS cnt FROM report_snapshots WHERE session_id = ?")
        .get(s1.id) as { cnt: number };
      const turnCount = repo.db
        .prepare("SELECT COUNT(*) AS cnt FROM session_turns WHERE session_id = ?")
        .get(s1.id) as { cnt: number };

      expect(eventCount.cnt).toBe(0);
      expect(evidenceCount.cnt).toBe(0);
      expect(snapshotCount.cnt).toBe(0);
      expect(turnCount.cnt).toBe(0);
    } finally {
      repo.close();
    }
  });

  it("supports session CRUD ordering, status/agent updates, report snapshots, and safe close", () => {
    const db = initDatabase(":memory:");
    const repo = new AnchorRepository(db);

    const sOld = repo.createSession({
      title: "Older Session",
      ticker: "MSFT",
      preferredAgent: "agy",
      createdAt: "2026-12-19T07:00:00Z",
      updatedAt: "2026-12-19T07:00:00Z",
    });
    const sNew = repo.createSession({
      title: "Newer Session",
      preferredAgent: "codex",
      createdAt: "2026-12-19T08:00:00Z",
      updatedAt: "2026-12-19T08:00:00Z",
    });

    expect(sOld.ticker).toBe("MSFT");
    expect(sNew.ticker).toBeNull();
    expect(repo.listSessions().map((s) => s.id)).toEqual([sNew.id, sOld.id]);

    // Updating sOld moves it to the top of listSessions()
    const updated = repo.updateSessionStatus(sOld.id, "PAUSED_QUOTA", {
      preferredAgent: "codex",
      updatedAt: "2026-12-19T09:00:00Z",
    });
    expect(updated?.status).toBe("PAUSED_QUOTA");
    expect(updated?.preferredAgent).toBe("codex");
    expect(repo.listSessions().map((s) => s.id)).toEqual([sOld.id, sNew.id]);

    // Updating status without preferredAgent preserves existing agent
    const updatedAgain = repo.updateSessionStatus(sOld.id, "COMPLETED");
    expect(updatedAgain?.status).toBe("COMPLETED");
    expect(updatedAgain?.preferredAgent).toBe("codex");

    // Non-existent session update returns null
    expect(repo.updateSessionStatus("missing-id", "FAILED")).toBeNull();

    // Report snapshots: null before saving, then latest returned
    expect(repo.getLatestReportSnapshot(sOld.id)).toBeNull();
    const firstSnap = repo.saveReportSnapshot(
      sOld.id,
      {
        schemaVersion: 1,
        markdown: "# Draft 1",
        frozenEvidence: [],
        audit: { validCitations: [], missingCitations: [], unusedEvidenceIds: [] },
      },
      { id: "snap-1", createdAt: "2026-12-19T09:01:00Z" },
    );
    const secondSnap = repo.saveReportSnapshot(
      sOld.id,
      {
        schemaVersion: 1,
        markdown: "# Final Report",
        frozenEvidence: [],
        audit: { validCitations: [], missingCitations: [], unusedEvidenceIds: [] },
      },
      { id: "snap-2", createdAt: "2026-12-19T09:02:00Z" },
    );

    expect(firstSnap.id).toBe("snap-1");
    const latest = repo.getLatestReportSnapshot(sOld.id);
    expect(latest?.id).toBe(secondSnap.id);
    expect(latest?.bundle.markdown).toBe("# Final Report");

    // Calling close() twice is safe
    repo.close();
    repo.close();
    expect(db.open).toBe(false);
  });

  it("canonicalJson handles primitives, undefined keys, arrays, and toJSON objects deterministically", () => {
    expect(canonicalJson(null)).toBe("null");
    expect(canonicalJson(undefined)).toBe("null");
    expect(canonicalJson(42)).toBe("42");
    expect(canonicalJson("hello")).toBe('"hello"');
    expect(canonicalJson([1, undefined, { b: 2, a: 1 }])).toBe('[1,null,{"a":1,"b":2}]');
    expect(canonicalJson({ keep: 1, drop: undefined })).toBe('{"keep":1}');
    expect(canonicalJson(new Date("2026-12-19T00:00:00.000Z"))).toBe('"2026-12-19T00:00:00.000Z"');

    const h1 = computeEvidenceHash("S1", { b: 2, a: 1, skip: undefined });
    const h2 = computeEvidenceHash("S1", { a: 1, b: 2 });
    expect(h1).toEqual(h2);
  });

  it("creates and reads a pending clarification set", () => {
    const repo = new AnchorRepository(":memory:");
    try {
      const session = repo.createSession({
        id: "clarification-session",
        title: "Clarification",
        preferredAgent: "agy",
      });
      const input: ClarificationSet = {
        sessionId: session.id,
        turnId: "clarification-turn",
        questions: [
          {
            id: "scope",
            prompt: "Which scope should the report use?",
            options: [
              { id: "us", label: "United States", custom: false },
              { id: "global", label: "Global", custom: false },
            ],
            allowCustom: false,
          },
        ],
        createdAt: "2026-12-19T10:00:00.000Z",
        expiresAt: "2026-12-19T10:05:00.000Z",
      };

      expect(repo.createClarificationSet(input)).toEqual(input);
      expect(repo.getClarificationSet(session.id, input.turnId)).toEqual({
        ...input,
        status: "pending",
        answeredAt: null,
      });
    } finally {
      repo.close();
    }
  });

  it("returns null when the clarification set belongs to another session", () => {
    const repo = new AnchorRepository(":memory:");
    try {
      const owner = repo.createSession({
        id: "clarification-owner",
        title: "Owner",
        preferredAgent: "agy",
      });
      const other = repo.createSession({
        id: "clarification-other",
        title: "Other",
        preferredAgent: "agy",
      });
      repo.createClarificationSet({
        sessionId: owner.id,
        turnId: "shared-turn-id",
        questions: [
          {
            id: "choice",
            prompt: "Choose one",
            options: [
              { id: "first", label: "First", custom: false },
              { id: "second", label: "Second", custom: false },
            ],
            allowCustom: false,
          },
        ],
        createdAt: "2026-12-19T10:00:00.000Z",
        expiresAt: "2026-12-19T10:05:00.000Z",
      });

      expect(repo.getClarificationSet(other.id, "shared-turn-id")).toBeNull();
    } finally {
      repo.close();
    }
  });

  it("consumes clarification answers with session, status, expiry, and option checks", () => {
    const repo = new AnchorRepository(":memory:");
    try {
      const session = repo.createSession({
        id: "answer-session",
        title: "Answer Clarification",
        preferredAgent: "agy",
      });
      const otherSession = repo.createSession({
        id: "answer-other-session",
        title: "Other Session",
        preferredAgent: "agy",
      });
      const set = {
        sessionId: session.id,
        turnId: "answer-turn",
        questions: [
          {
            id: "scope",
            prompt: "Which scope should the report use?",
            options: [
              { id: "us", label: "United States", custom: false },
              { id: "global", label: "Global", custom: false },
            ],
            allowCustom: false,
          },
        ],
        createdAt: new Date(Date.now() - 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      } satisfies ClarificationSet;

      repo.createClarificationSet(set);
      const answer = {
        answerToTurnId: set.turnId,
        questionId: "scope",
        optionId: "global",
      };

      expect(repo.answerClarification(session.id, answer)).toEqual({ set, answer });
      expect(repo.getClarificationSet(session.id, set.turnId)?.status).toBe("answered");
      expect(() => repo.answerClarification(session.id, answer)).toThrow();
      expect(() => repo.answerClarification(otherSession.id, answer)).toThrow();

      const expiredSet = {
        ...set,
        turnId: "expired-answer-turn",
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      };
      repo.createClarificationSet(expiredSet);
      expect(() =>
        repo.answerClarification(session.id, {
          answerToTurnId: expiredSet.turnId,
          questionId: "scope",
          optionId: "global",
        }),
      ).toThrow();

      const invalidOptionSet = { ...set, turnId: "invalid-option-turn" };
      repo.createClarificationSet(invalidOptionSet);
      expect(() =>
        repo.answerClarification(session.id, {
          answerToTurnId: invalidOptionSet.turnId,
          questionId: "scope",
          optionId: "unknown",
        }),
      ).toThrow();
    } finally {
      repo.close();
    }
  });

  it("TC-P2-DB-01: migrates v1 SQLite database to v2 losslessly and enables agent_report & session_turns", () => {
    const dbPath = createTempDbPath("v1-upgrade.db");
    mkdirSync(dirname(dbPath), { recursive: true });

    // Construct an authentic Phase 1 (user_version = 1) database
    const legacyDb = new Database(dbPath);
    try {
      legacyDb.pragma("journal_mode = WAL");
      legacyDb.pragma("busy_timeout = 5000");
      legacyDb.pragma("foreign_keys = ON");
      legacyDb.exec(`
        CREATE TABLE research_sessions (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          ticker TEXT,
          status TEXT NOT NULL CHECK(status IN ('IDLE','RUNNING','PAUSED_QUOTA','INTERRUPTED','COMPLETED','FAILED')),
          preferred_agent TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE event_log (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
          event_type TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE INDEX idx_event_log_session_seq ON event_log (session_id, seq);

        CREATE TABLE evidence_records (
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

        CREATE TABLE report_snapshots (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
          schema_version INTEGER NOT NULL,
          bundle_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
      `);
      legacyDb.pragma("user_version = 1");

      legacyDb
        .prepare(
          `INSERT INTO research_sessions (id, title, ticker, status, preferred_agent, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "legacy-s1",
          "Legacy AAPL Session",
          "AAPL",
          "COMPLETED",
          "agy",
          "2026-12-18T10:00:00Z",
          "2026-12-18T10:15:00Z",
        );

      legacyDb
        .prepare(
          `INSERT INTO evidence_records (
            evidence_id, session_id, kind, source, title, url, as_of,
            summary, payload_json, content_hash, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "ev_11223344",
          "legacy-s1",
          "data",
          "yahoo_quote",
          "AAPL Legacy Quote",
          "https://finance.yahoo.com/quote/AAPL",
          "2026-12-18T10:01:00Z",
          "Legacy quote record",
          JSON.stringify({ price: 205.5 }),
          "1122334455667788",
          "2026-12-18T10:01:00Z",
        );

      legacyDb
        .prepare(
          `INSERT INTO event_log (session_id, event_type, payload_json, created_at)
           VALUES (?, ?, ?, ?)`,
        )
        .run(
          "legacy-s1",
          "session.state",
          JSON.stringify({
            sessionId: "legacy-s1",
            type: "session.state",
            status: "COMPLETED",
            timestamp: "2026-12-18T10:15:00Z",
            schemaVersion: 1,
          }),
          "2026-12-18T10:15:00Z",
        );

      // Confirm v1 schema rejects 'agent_report' before migration
      expect(() =>
        legacyDb
          .prepare(
            `INSERT INTO evidence_records (
              evidence_id, session_id, kind, source, title, url, as_of,
              summary, payload_json, content_hash, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            "ev_99887766",
            "legacy-s1",
            "agent_report",
            "specialist:equity",
            "Blocked in v1",
            null,
            "2026-12-18T10:02:00Z",
            "Should fail",
            "{}",
            "9988776655443322",
            "2026-12-18T10:02:00Z",
          ),
      ).toThrow();
    } finally {
      legacyDb.close();
    }

    // Open with v2 initDatabase -> triggers lossless v1 -> v2 migration
    const repo = new AnchorRepository(dbPath);
    try {
      expect(repo.db.pragma("user_version", { simple: true })).toBe(SCHEMA_USER_VERSION);
      expect(repo.db.pragma("foreign_keys", { simple: true })).toBe(1);
      expect(repo.db.pragma("journal_mode", { simple: true })).toBe("wal");
      expect(repo.db.pragma("busy_timeout", { simple: true })).toBe(5000);

      // All pre-existing data must be preserved intact
      const legacySession = repo.getSession("legacy-s1");
      expect(legacySession?.title).toBe("Legacy AAPL Session");
      expect(legacySession?.ticker).toBe("AAPL");

      const legacyEvidence = repo.getEvidence("legacy-s1", "ev_11223344");
      expect(legacyEvidence).not.toBeNull();
      expect(legacyEvidence?.kind).toBe("data");
      expect(legacyEvidence?.rawPayload).toEqual({ price: 205.5 });

      const legacyEvents = repo.listEventsAfter("legacy-s1");
      expect(legacyEvents).toHaveLength(1);
      expect(legacyEvents[0]?.type).toBe("session.state");

      // Can now write kind='agent_report' evidence and session_turns
      const agentReport = repo.recordEvidence({
        sessionId: "legacy-s1",
        kind: "agent_report",
        source: "specialist:equity",
        title: "权益基本面研究 专项报告",
        asOf: "2026-12-19T12:00:00Z",
        summary: "AAPL fundamentals strong",
        rawPayload: { agent: "equity", markdown: "## Summary\nStrong moat." },
      });
      expect(agentReport.kind).toBe("agent_report");
      expect(EVIDENCE_ID_REGEX.test(agentReport.evidenceId)).toBe(true);
      expect(repo.listEvidence("legacy-s1")).toHaveLength(2);

      const turn = repo.createTurn({
        sessionId: "legacy-s1",
        prompt: "Follow up on valuation",
        mode: "auto",
        agentId: "agy",
        skillId: "dcf-valuation",
      });
      expect(turn.turnIndex).toBe(1);
      expect(turn.mode).toBe("auto");
      expect(turn.skillId).toBe("dcf-valuation");
    } finally {
      repo.close();
    }

    // Re-opening already-migrated v2 DB must be idempotent with no data loss
    const repo2 = new AnchorRepository(dbPath);
    try {
      expect(repo2.db.pragma("user_version", { simple: true })).toBe(SCHEMA_USER_VERSION);
      expect(repo2.listEvidence("legacy-s1")).toHaveLength(2);
      expect(repo2.listTurns("legacy-s1")).toHaveLength(1);
    } finally {
      repo2.close();
    }

    // Unsupported future user_version must throw and close handle cleanly
    const futurePath = createTempDbPath("future.db");
    mkdirSync(dirname(futurePath), { recursive: true });
    const futureRaw = new Database(futurePath);
    futureRaw.pragma("user_version = 99");
    futureRaw.close();
    expect(() => initDatabase(futurePath)).toThrow(/Unsupported database schema user_version 99/);
  });

  it("TC-P2-DB-02: supports session_turns CRUD, turnIndex ordering, report hydration, and crash reconciliation", () => {
    const repo = new AnchorRepository(":memory:");
    try {
      const s1 = repo.createSession({
        id: "S-turns-1",
        title: "Multi-turn Research",
        status: "RUNNING",
        preferredAgent: "agy",
      });
      const s2 = repo.createSession({
        id: "S-turns-2",
        title: "Other Session",
        status: "COMPLETED",
        preferredAgent: "codex",
      });

      // Empty session turn queries
      expect(repo.listTurns(s1.id)).toEqual([]);
      expect(repo.getLatestTurn(s1.id)).toBeNull();
      expect(repo.getTurn("non-existent-turn")).toBeNull();

      // Turn 1: Plan mode with skill
      const t1 = repo.createTurn({
        id: "turn-1",
        sessionId: s1.id,
        prompt: "Draft a research plan for NVDA",
        mode: "plan",
        agentId: "agy",
        skillId: "full-analysis",
        createdAt: "2026-12-19T10:00:00Z",
      });
      expect(t1.turnIndex).toBe(1);
      expect(t1.mode).toBe("plan");
      expect(t1.skillId).toBe("full-analysis");
      expect(t1.status).toBe("RUNNING");
      expect(t1.report).toBeNull();
      expect(t1.completedAt).toBeNull();
      expect(t1).not.toHaveProperty("approvedPlanTurnId");
      expect(sessionTurnSchema.parse(t1)).toEqual(t1);

      const planBundle: ReportBundle = {
        schemaVersion: 1,
        sessionId: s1.id,
        title: "NVDA Plan",
        markdown: "## Research Plan\n1. Pull SEC filings.",
        frozenEvidence: [],
        audit: { validCitations: [], missingCitations: [], unusedEvidenceIds: [] },
        generatedAt: "2026-12-19T10:01:00Z",
      };
      const planSnap = repo.saveReportSnapshot(s1.id, planBundle, {
        id: "snap-plan-1",
        createdAt: "2026-12-19T10:01:00Z",
      });

      const t1Completed = repo.updateTurnStatus(t1.id, "COMPLETED", {
        reportSnapshotId: planSnap.id,
        completedAt: "2026-12-19T10:01:05Z",
      });
      expect(t1Completed?.status).toBe("COMPLETED");
      expect(t1Completed?.completedAt).toBe("2026-12-19T10:01:05Z");
      expect(t1Completed?.report?.markdown).toBe("## Research Plan\n1. Pull SEC filings.");
      expect(sessionTurnSchema.parse(t1Completed)).toEqual(t1Completed);

      // Turn 2: Auto mode (default mode, default id, default status)
      const t2 = repo.createTurn({
        sessionId: s1.id,
        prompt: "Execute the plan",
        agentId: "agy",
        approvedPlanTurnId: t1.id,
      });
      expect(t2.turnIndex).toBe(2);
      expect(t2.mode).toBe("auto");
      expect(t2.skillId).toBeNull();
      expect(t2.approvedPlanTurnId).toBe(t1.id);
      expect(t2.status).toBe("RUNNING");
      expect(repo.getTurn(t2.id)?.approvedPlanTurnId).toBe(t1.id);

      // Update status without reportSnapshotId and without explicit completedAt
      const t2Paused = repo.updateTurnStatus(t2.id, "PAUSED_QUOTA");
      expect(t2Paused?.status).toBe("PAUSED_QUOTA");
      expect(t2Paused?.completedAt).not.toBeNull();

      // Resume back to RUNNING clears completedAt
      const t2Resumed = repo.updateTurnStatus(t2.id, "RUNNING");
      expect(t2Resumed?.status).toBe("RUNNING");
      expect(t2Resumed?.completedAt).toBeNull();

      // Turn 3: Another RUNNING turn in s1
      const t3 = repo.createTurn({
        sessionId: s1.id,
        prompt: "Follow up on risk",
        mode: "auto",
        agentId: "codex",
      });
      expect(t3.turnIndex).toBe(3);

      // Independent session s2 starts at turnIndex 1 with FAILED status
      const s2t1 = repo.createTurn({
        sessionId: s2.id,
        prompt: "Check MSFT",
        agentId: "codex",
        status: "FAILED",
      });
      expect(s2t1.turnIndex).toBe(1);

      // listTurns ordered ascending by turnIndex; getLatestTurn returns turn 3
      const s1Turns = repo.listTurns(s1.id);
      expect(s1Turns.map((t) => t.turnIndex)).toEqual([1, 2, 3]);
      expect(s1Turns[0]?.report?.title).toBe("NVDA Plan");
      expect(repo.getLatestTurn(s1.id)?.id).toBe(t3.id);

      // Updating a non-existent turn returns null
      expect(repo.updateTurnStatus("missing-turn", "FAILED")).toBeNull();

      // Crash reconciliation marks RUNNING sessions and RUNNING turns as INTERRUPTED
      const reconcileAt = "2026-12-19T11:00:00Z";
      const affectedSessions = repo.reconcileInterruptedSessions(reconcileAt);
      expect(affectedSessions).toBe(1);

      expect(repo.getSession(s1.id)?.status).toBe("INTERRUPTED");
      expect(repo.getSession(s2.id)?.status).toBe("COMPLETED");

      expect(repo.getTurn(t1.id)?.status).toBe("COMPLETED");
      expect(repo.getTurn(t1.id)?.completedAt).toBe("2026-12-19T10:01:05Z");
      expect(repo.getTurn(t2.id)?.status).toBe("INTERRUPTED");
      expect(repo.getTurn(t2.id)?.completedAt).toBe(reconcileAt);
      expect(repo.getTurn(t3.id)?.status).toBe("INTERRUPTED");
      expect(repo.getTurn(t3.id)?.completedAt).toBe(reconcileAt);
      expect(repo.getTurn(s2t1.id)?.status).toBe("FAILED");

      // Deleting a session cascades to turns, evidence, events, and snapshots
      expect(repo.deleteSession(s1.id)).toBe(true);
      expect(repo.deleteSession(s1.id)).toBe(false);
      expect(repo.getSession(s1.id)).toBeNull();
      expect(repo.listTurns(s1.id)).toEqual([]);
      expect(repo.getSession(s2.id)).not.toBeNull();
    } finally {
      repo.close();
    }
  });

  it("TC-CLR-DB-01: migrates v2/v3/v4/v5 databases to v6 losslessly with zero foreign key violations", () => {
    for (const legacyVersion of [2, 3, 4, 5] as const) {
      const dbPath = createTempDbPath(`v${legacyVersion}-to-v6.db`);
      mkdirSync(dirname(dbPath), { recursive: true });

      const legacyDb = new Database(dbPath);
      try {
        legacyDb.pragma("journal_mode = WAL");
        legacyDb.pragma("busy_timeout = 5000");
        legacyDb.pragma("foreign_keys = ON");
        legacyDb.exec(`
          CREATE TABLE research_sessions (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            ticker TEXT,
            status TEXT NOT NULL CHECK(status IN ('IDLE','RUNNING','PAUSED_QUOTA','INTERRUPTED','COMPLETED','FAILED')),
            preferred_agent TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );

          CREATE TABLE event_log (
            seq INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
            event_type TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            created_at TEXT NOT NULL
          );

          CREATE TABLE evidence_records (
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

          CREATE TABLE report_snapshots (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
            schema_version INTEGER NOT NULL,
            bundle_json TEXT NOT NULL,
            created_at TEXT NOT NULL
          );

          CREATE TABLE session_turns (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
            turn_index INTEGER NOT NULL,
            prompt TEXT NOT NULL,
            mode TEXT NOT NULL CHECK(mode IN ('auto','plan')),
            agent_id TEXT NOT NULL,
            skill_id TEXT,
            ${legacyVersion >= 5 ? "approved_plan_turn_id TEXT REFERENCES session_turns(id) ON DELETE SET NULL," : ""}
            ${legacyVersion >= 5 ? "requested_config TEXT," : ""}
            ${legacyVersion >= 5 ? "actual_config TEXT," : ""}
            status TEXT NOT NULL CHECK(status IN ('RUNNING','COMPLETED','PAUSED_QUOTA','INTERRUPTED','FAILED')),
            report_snapshot_id TEXT REFERENCES report_snapshots(id) ON DELETE SET NULL,
            created_at TEXT NOT NULL,
            completed_at TEXT,
            UNIQUE(session_id, turn_index)
          );
        `);

        if (legacyVersion >= 4) {
          legacyDb.exec(`
            CREATE TABLE clarification_sets (
              id TEXT PRIMARY KEY,
              session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
              turn_id TEXT NOT NULL,
              payload_json TEXT NOT NULL,
              status TEXT NOT NULL CHECK(status IN ('created','pending','answered')),
              created_at TEXT NOT NULL,
              expires_at TEXT,
              answered_at TEXT
            );
          `);
        }

        legacyDb.pragma(`user_version = ${legacyVersion}`);

        legacyDb
          .prepare(
            `INSERT INTO research_sessions (id, title, ticker, status, preferred_agent, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            "sess-1",
            `Legacy v${legacyVersion}`,
            "AAPL",
            "COMPLETED",
            "codex",
            "2026-12-18T10:00:00Z",
            "2026-12-18T10:05:00Z",
          );

        if (legacyVersion >= 5) {
          legacyDb
            .prepare(
              `INSERT INTO session_turns (
                id, session_id, turn_index, prompt, mode, agent_id, skill_id,
                approved_plan_turn_id, requested_config, actual_config, status,
                report_snapshot_id, created_at, completed_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
            )
            .run(
              "turn-plan",
              "sess-1",
              1,
              "Plan research",
              "plan",
              "codex",
              null,
              null,
              JSON.stringify({ modelId: "m1", effortId: "medium" }),
              JSON.stringify({ modelId: "m1", effortId: "medium" }),
              "COMPLETED",
              "2026-12-18T10:00:00Z",
              "2026-12-18T10:01:00Z",
            );
          legacyDb
            .prepare(
              `INSERT INTO session_turns (
                id, session_id, turn_index, prompt, mode, agent_id, skill_id,
                approved_plan_turn_id, requested_config, actual_config, status,
                report_snapshot_id, created_at, completed_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
            )
            .run(
              "turn-exec",
              "sess-1",
              2,
              "Execute plan",
              "auto",
              "codex",
              null,
              "turn-plan",
              null,
              null,
              "COMPLETED",
              "2026-12-18T10:02:00Z",
              "2026-12-18T10:05:00Z",
            );
        } else {
          legacyDb
            .prepare(
              `INSERT INTO session_turns (
                id, session_id, turn_index, prompt, mode, agent_id, skill_id,
                status, report_snapshot_id, created_at, completed_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
            )
            .run(
              "turn-plan",
              "sess-1",
              1,
              "Plan research",
              "plan",
              "codex",
              null,
              "COMPLETED",
              "2026-12-18T10:00:00Z",
              "2026-12-18T10:01:00Z",
            );
        }

        if (legacyVersion >= 4) {
          legacyDb
            .prepare(
              `INSERT INTO clarification_sets (
                id, session_id, turn_id, payload_json, status, created_at, expires_at, answered_at
              ) VALUES (?, ?, ?, ?, 'answered', ?, ?, ?)`,
            )
            .run(
              "clr-legacy-1",
              "sess-1",
              "turn-plan",
              JSON.stringify({
                sessionId: "sess-1",
                turnId: "turn-plan",
                questions: [
                  {
                    id: "scope",
                    prompt: "Scope?",
                    options: [
                      { id: "us", label: "US", custom: false },
                      { id: "hk", label: "HK", custom: false },
                    ],
                    allowCustom: false,
                  },
                ],
                createdAt: "2026-12-18T10:00:00.000Z",
                expiresAt: "2026-12-18T10:30:00.000Z",
              }),
              "2026-12-18T10:00:00.000Z",
              "2026-12-18T10:30:00.000Z",
              "2026-12-18T10:01:00.000Z",
            );
        }
      } finally {
        legacyDb.close();
      }

      const repo = new AnchorRepository(dbPath);
      try {
        expect(repo.db.pragma("user_version", { simple: true })).toBe(SCHEMA_USER_VERSION);
        expect(repo.db.pragma("foreign_keys", { simple: true })).toBe(1);
        expect(repo.db.pragma("foreign_key_check")).toEqual([]);

        expect(repo.getSession("sess-1")?.title).toBe(`Legacy v${legacyVersion}`);
        expect(repo.getTurn("turn-plan")?.status).toBe("COMPLETED");
        if (legacyVersion >= 5) {
          expect(repo.getTurn("turn-plan")?.requestedConfig).toEqual({
            modelId: "m1",
            effortId: "medium",
          });
          expect(repo.getTurn("turn-exec")?.approvedPlanTurnId).toBe("turn-plan");
        }
        if (legacyVersion >= 4) {
          expect(repo.getClarificationSet("sess-1", "turn-plan")?.status).toBe("answered");
        }

        // Verify v6 constraints allow AWAITING_CLARIFICATION, cancelled, and answers_json
        const updatedSession = repo.updateSessionStatus("sess-1", "AWAITING_CLARIFICATION");
        expect(updatedSession?.status).toBe("AWAITING_CLARIFICATION");

        const newTurn = repo.createTurn({
          sessionId: "sess-1",
          prompt: "Clarify scope",
          agentId: "codex",
          status: "AWAITING_CLARIFICATION",
        });
        expect(newTurn.status).toBe("AWAITING_CLARIFICATION");

        repo.createClarificationSet({
          sessionId: "sess-1",
          turnId: newTurn.id,
          questions: [
            {
              id: "horizon",
              prompt: "Time horizon?",
              options: [
                { id: "short", label: "3M", custom: false },
                { id: "long", label: "1Y", custom: false },
              ],
              allowCustom: false,
            },
          ],
          createdAt: "2026-12-24T10:00:00.000Z",
          expiresAt: "2026-12-24T10:30:00.000Z",
        });
        expect(repo.cancelPendingClarification("sess-1")).toBe(1);
        expect(repo.getClarificationSet("sess-1", newTurn.id)?.status).toBe("cancelled");
        expect(repo.db.pragma("foreign_key_check")).toEqual([]);
      } finally {
        repo.close();
      }
    }
  });

  it("TC-CLR-DB-02: reconcileInterruptedSessions preserves unexpired AWAITING_CLARIFICATION and converges expired/null-expiry ones", () => {
    const repo = new AnchorRepository(":memory:");
    try {
      const nowIso = "2026-12-24T12:00:00.000Z";

      // 1. RUNNING session -> INTERRUPTED
      const sRunning = repo.createSession({
        id: "s-running",
        title: "Running",
        status: "RUNNING",
        preferredAgent: "codex",
      });
      const tRunning = repo.createTurn({
        sessionId: sRunning.id,
        prompt: "running",
        agentId: "codex",
        status: "RUNNING",
      });

      // 2. Unexpired AWAITING_CLARIFICATION -> preserved
      const sValid = repo.createSession({
        id: "s-await-valid",
        title: "Awaiting valid",
        status: "AWAITING_CLARIFICATION",
        preferredAgent: "codex",
      });
      const tValid = repo.createTurn({
        sessionId: sValid.id,
        prompt: "valid wait",
        agentId: "codex",
        status: "AWAITING_CLARIFICATION",
      });
      repo.createClarificationSet({
        sessionId: sValid.id,
        turnId: tValid.id,
        questions: [
          {
            id: "q1",
            prompt: "Pick one",
            options: [
              { id: "a", label: "A", custom: false },
              { id: "b", label: "B", custom: false },
            ],
            allowCustom: false,
          },
        ],
        createdAt: "2026-12-24T11:50:00.000Z",
        expiresAt: "2026-12-24T12:20:00.000Z",
      });

      // 3. Expired AWAITING_CLARIFICATION -> INTERRUPTED
      const sExpired = repo.createSession({
        id: "s-await-expired",
        title: "Awaiting expired",
        status: "AWAITING_CLARIFICATION",
        preferredAgent: "codex",
      });
      const tExpired = repo.createTurn({
        sessionId: sExpired.id,
        prompt: "expired wait",
        agentId: "codex",
        status: "AWAITING_CLARIFICATION",
      });
      repo.createClarificationSet({
        sessionId: sExpired.id,
        turnId: tExpired.id,
        questions: [
          {
            id: "q1",
            prompt: "Pick one",
            options: [
              { id: "a", label: "A", custom: false },
              { id: "b", label: "B", custom: false },
            ],
            allowCustom: false,
          },
        ],
        createdAt: "2026-12-24T11:00:00.000Z",
        expiresAt: "2026-12-24T11:30:00.000Z",
      });

      // 4. NULL expires_at AWAITING_CLARIFICATION -> INTERRUPTED
      const sNullExp = repo.createSession({
        id: "s-await-null",
        title: "Awaiting null expiry",
        status: "AWAITING_CLARIFICATION",
        preferredAgent: "codex",
      });
      const tNullExp = repo.createTurn({
        sessionId: sNullExp.id,
        prompt: "null expiry wait",
        agentId: "codex",
        status: "AWAITING_CLARIFICATION",
      });
      repo.db
        .prepare(
          `INSERT INTO clarification_sets (id, session_id, turn_id, payload_json, status, created_at, expires_at)
           VALUES (?, ?, ?, ?, 'pending', ?, NULL)`,
        )
        .run(
          "clr-null-exp",
          sNullExp.id,
          tNullExp.id,
          JSON.stringify({
            sessionId: sNullExp.id,
            turnId: tNullExp.id,
            questions: [
              {
                id: "q1",
                prompt: "Pick one",
                options: [
                  { id: "a", label: "A", custom: false },
                  { id: "b", label: "B", custom: false },
                ],
                allowCustom: false,
              },
            ],
            createdAt: "2026-12-24T11:50:00.000Z",
            expiresAt: "2026-12-24T12:20:00.000Z",
          }),
          "2026-12-24T11:50:00.000Z",
        );

      const affected = repo.reconcileInterruptedSessions(nowIso);
      expect(affected).toBe(3);

      expect(repo.getSession(sRunning.id)?.status).toBe("INTERRUPTED");
      expect(repo.getTurn(tRunning.id)?.status).toBe("INTERRUPTED");

      expect(repo.getSession(sValid.id)?.status).toBe("AWAITING_CLARIFICATION");
      expect(repo.getTurn(tValid.id)?.status).toBe("AWAITING_CLARIFICATION");

      expect(repo.getSession(sExpired.id)?.status).toBe("INTERRUPTED");
      expect(repo.getTurn(tExpired.id)?.status).toBe("INTERRUPTED");

      expect(repo.getSession(sNullExp.id)?.status).toBe("INTERRUPTED");
      expect(repo.getTurn(tNullExp.id)?.status).toBe("INTERRUPTED");
    } finally {
      repo.close();
    }
  });

  it("TC-CLR-DB-03: getPendingClarification, reconcileExpiredClarification, and cancelPendingClarification handle expiry and null expires_at", () => {
    const repo = new AnchorRepository(":memory:");
    try {
      const session = repo.createSession({
        id: "s-pending",
        title: "Pending",
        status: "AWAITING_CLARIFICATION",
        preferredAgent: "codex",
      });
      const turn = repo.createTurn({
        sessionId: session.id,
        prompt: "Need info",
        agentId: "codex",
        status: "AWAITING_CLARIFICATION",
      });
      const set: ClarificationSet = {
        sessionId: session.id,
        turnId: turn.id,
        questions: [
          {
            id: "scope",
            prompt: "Scope?",
            options: [
              { id: "us", label: "US", custom: false },
              { id: "global", label: "Global", custom: false },
            ],
            allowCustom: false,
          },
        ],
        createdAt: "2026-12-24T10:00:00.000Z",
        expiresAt: "2026-12-24T10:30:00.000Z",
      };
      repo.createClarificationSet(set);

      const beforeExpiry = Date.parse("2026-12-24T10:15:00.000Z");
      const atExpiry = Date.parse("2026-12-24T10:30:00.000Z");

      expect(repo.getPendingClarification(session.id, beforeExpiry)).toEqual(set);
      expect(repo.reconcileExpiredClarification(session.id, beforeExpiry)).toBe(false);
      expect(repo.getSession(session.id)?.status).toBe("AWAITING_CLARIFICATION");

      // Expired
      expect(repo.getPendingClarification(session.id, atExpiry)).toBeNull();
      expect(repo.reconcileExpiredClarification(session.id, atExpiry)).toBe(true);
      expect(repo.getSession(session.id)?.status).toBe("INTERRUPTED");
      expect(repo.getTurn(turn.id)?.status).toBe("INTERRUPTED");
      // Second reconcile is a no-op
      expect(repo.reconcileExpiredClarification(session.id, atExpiry)).toBe(false);

      // Cancel pending set
      expect(repo.cancelPendingClarification(session.id)).toBe(1);
      expect(repo.getPendingClarification(session.id, beforeExpiry)).toBeNull();
      expect(repo.getClarificationSet(session.id, turn.id)?.status).toBe("cancelled");

      // Null expires_at is treated as expired
      repo.db
        .prepare(
          `INSERT INTO clarification_sets (id, session_id, turn_id, payload_json, status, created_at, expires_at)
           VALUES ('clr-null', ?, ?, ?, 'pending', '2026-12-24T10:00:00.000Z', NULL)`,
        )
        .run(session.id, turn.id, JSON.stringify(set));
      expect(repo.getPendingClarification(session.id, beforeExpiry)).toBeNull();
    } finally {
      repo.close();
    }
  });

  it("TC-CLR-DB-04: enforces unified single and batch clarification answer validation and persists answers_json", () => {
    const repo = new AnchorRepository(":memory:");
    try {
      const nowMs = Date.parse("2026-12-24T10:10:00.000Z");
      const session = repo.createSession({
        id: "s-batch",
        title: "Batch",
        preferredAgent: "codex",
      });
      const otherSession = repo.createSession({
        id: "s-other",
        title: "Other",
        preferredAgent: "codex",
      });

      const multiSet: ClarificationSet = {
        sessionId: session.id,
        turnId: "turn-multi",
        questions: [
          {
            id: "ticker",
            prompt: "Which ticker?",
            options: [
              { id: "nvda", label: "NVDA", custom: false },
              { id: "other", label: "Other", custom: true },
            ],
            allowCustom: false,
          },
          {
            id: "horizon",
            prompt: "Investment horizon?",
            options: [
              { id: "short", label: "3M", custom: false },
              { id: "long", label: "1Y", custom: false },
            ],
            allowCustom: true,
          },
        ],
        createdAt: "2026-12-24T10:00:00.000Z",
        expiresAt: "2026-12-24T10:30:00.000Z",
      };
      repo.createClarificationSet(multiSet);

      // Multi-question set rejects single-question format
      expect(() =>
        repo.answerClarification(
          session.id,
          { answerToTurnId: "turn-multi", questionId: "ticker", optionId: "nvda" },
          nowMs,
        ),
      ).toThrow("All clarification questions must be answered together");

      // Cross-session rejected
      expect(() =>
        repo.answerClarificationBatch(
          otherSession.id,
          {
            answerToTurnId: "turn-multi",
            answers: [
              { questionId: "ticker", optionId: "nvda" },
              { questionId: "horizon", optionId: "long" },
            ],
          },
          nowMs,
        ),
      ).toThrow("Clarification set belongs to another session");

      // Missing question rejected
      expect(() =>
        repo.answerClarificationBatch(
          session.id,
          {
            answerToTurnId: "turn-multi",
            answers: [{ questionId: "ticker", optionId: "nvda" }],
          },
          nowMs,
        ),
      ).toThrow("All clarification questions must be answered together");

      // Duplicate questionId rejected
      expect(() =>
        repo.answerClarificationBatch(
          session.id,
          {
            answerToTurnId: "turn-multi",
            answers: [
              { questionId: "ticker", optionId: "nvda" },
              { questionId: "ticker", optionId: "other", customText: "AAPL" },
            ],
          },
          nowMs,
        ),
      ).toThrow(/Duplicate clarification answer/);

      // Unknown optionId rejected
      expect(() =>
        repo.answerClarificationBatch(
          session.id,
          {
            answerToTurnId: "turn-multi",
            answers: [
              { questionId: "ticker", optionId: "bad" },
              { questionId: "horizon", optionId: "long" },
            ],
          },
          nowMs,
        ),
      ).toThrow("Clarification option not found");

      // Disallowed customText when neither allowCustom nor option.custom is true
      expect(() =>
        repo.answerClarificationBatch(
          session.id,
          {
            answerToTurnId: "turn-multi",
            answers: [
              { questionId: "ticker", optionId: "nvda", customText: "not allowed here" },
              { questionId: "horizon", optionId: "long" },
            ],
          },
          nowMs,
        ),
      ).toThrow("Custom clarification text is not allowed");

      // Expired batch rejected
      expect(() =>
        repo.answerClarificationBatch(
          session.id,
          {
            answerToTurnId: "turn-multi",
            answers: [
              { questionId: "ticker", optionId: "nvda" },
              { questionId: "horizon", optionId: "long" },
            ],
          },
          Date.parse("2026-12-24T10:31:00.000Z"),
        ),
      ).toThrow("Clarification set has expired");

      // Valid batch with option.custom: true + customText on q1 and allowCustom: true on q2
      const batchResult = repo.answerClarificationBatch(
        session.id,
        {
          answerToTurnId: "turn-multi",
          answers: [
            { questionId: "horizon", customText: "18 months" },
            { questionId: "ticker", optionId: "other", customText: "MSFT" },
          ],
        },
        nowMs,
      );
      expect(batchResult.set).toEqual(multiSet);
      expect(batchResult.answers).toEqual([
        {
          answerToTurnId: "turn-multi",
          questionId: "ticker",
          optionId: "other",
          customText: "MSFT",
        },
        {
          answerToTurnId: "turn-multi",
          questionId: "horizon",
          customText: "18 months",
        },
      ]);
      expect(repo.getClarificationSet(session.id, "turn-multi")?.status).toBe("answered");
      const storedRow = repo.db
        .prepare("SELECT answers_json FROM clarification_sets WHERE turn_id = ?")
        .get("turn-multi") as { answers_json: string | null };
      expect(JSON.parse(storedRow.answers_json ?? "null")).toEqual(batchResult.answers);

      // Single-question set rejects empty answer (neither optionId nor customText)
      repo.createClarificationSet({
        sessionId: session.id,
        turnId: "turn-single",
        questions: [
          {
            id: "focus",
            prompt: "Focus?",
            options: [
              { id: "val", label: "Valuation", custom: false },
              { id: "custom_opt", label: "Custom", custom: true },
            ],
            allowCustom: false,
          },
        ],
        createdAt: "2026-12-24T10:00:00.000Z",
        expiresAt: "2026-12-24T10:30:00.000Z",
      });
      expect(() =>
        repo.answerClarification(
          session.id,
          { answerToTurnId: "turn-single", questionId: "focus" },
          nowMs,
        ),
      ).toThrow("Clarification answer must include optionId or customText");

      // Single-question set allows customText when selected option has custom: true
      const singleResult = repo.answerClarification(
        session.id,
        {
          answerToTurnId: "turn-single",
          questionId: "focus",
          optionId: "custom_opt",
          customText: "Margin durability",
        },
        nowMs,
      );
      expect(singleResult.answer.customText).toBe("Margin durability");
      const singleStored = repo.db
        .prepare("SELECT answers_json FROM clarification_sets WHERE turn_id = ?")
        .get("turn-single") as { answers_json: string | null };
      expect(JSON.parse(singleStored.answers_json ?? "null")).toEqual([singleResult.answer]);
    } finally {
      repo.close();
    }
  });

  it("TC-DB-02: migrates v6 database to v7 losslessly without rebuilding legacy tables", () => {
    const dbPath = createTempDbPath("v6-to-v7.db");
    mkdirSync(dirname(dbPath), { recursive: true });
    const v6Db = new Database(dbPath);
    try {
      v6Db.pragma("foreign_keys = ON");
      v6Db.exec(`
        CREATE TABLE research_sessions (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          ticker TEXT,
          status TEXT NOT NULL CHECK(status IN ('IDLE','RUNNING','AWAITING_CLARIFICATION','PAUSED_QUOTA','INTERRUPTED','COMPLETED','FAILED')),
          preferred_agent TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE event_log (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
          event_type TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE evidence_records (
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

        CREATE TABLE report_snapshots (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
          schema_version INTEGER NOT NULL,
          bundle_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE clarification_sets (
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

        CREATE TABLE session_turns (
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

        CREATE TABLE product_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );

        CREATE TRIGGER tr_v6_no_rebuild_sentinel
          AFTER DELETE ON research_sessions
        BEGIN
          SELECT 1;
        END;
      `);

      v6Db
        .prepare(
          `INSERT INTO research_sessions (id, title, ticker, status, preferred_agent, created_at, updated_at)
           VALUES (?, ?, ?, 'COMPLETED', 'codex', ?, ?)`,
        )
        .run("s-v6", "V6 Apple Research", "AAPL", "2026-12-20T10:00:00Z", "2026-12-20T10:05:00Z");

      const sampleBundle: ReportBundle = {
        schemaVersion: 1,
        sessionId: "s-v6",
        title: "AAPL Report",
        generatedAt: "2026-12-20T10:05:00Z",
        markdown: "Apple revenue grew [ev_12345678].",
        frozenEvidence: [],
        audit: {
          validCitations: ["ev_12345678"],
          missingCitations: [],
          unusedEvidenceIds: [],
        },
      };
      v6Db
        .prepare(
          `INSERT INTO report_snapshots (id, session_id, schema_version, bundle_json, created_at)
           VALUES (?, ?, 1, ?, ?)`,
        )
        .run("snap-v6", "s-v6", JSON.stringify(sampleBundle), "2026-12-20T10:05:00Z");

      v6Db
        .prepare(
          `INSERT INTO session_turns (
             id, session_id, turn_index, prompt, mode, agent_id, skill_id,
             approved_plan_turn_id, requested_config, actual_config, plain_language,
             status, report_snapshot_id, created_at, completed_at
           ) VALUES (?, ?, 1, ?, 'auto', 'codex', NULL, NULL, NULL, NULL, 0, 'COMPLETED', ?, ?, ?)`,
        )
        .run(
          "turn-v6",
          "s-v6",
          "Analyze AAPL",
          "snap-v6",
          "2026-12-20T10:00:00Z",
          "2026-12-20T10:05:00Z",
        );

      v6Db
        .prepare(
          `INSERT INTO evidence_records (
             evidence_id, session_id, kind, source, title, url, as_of,
             summary, payload_json, content_hash, created_at
           ) VALUES (?, ?, 'data', 'yahoo:quote', 'AAPL quote', NULL, ?, ?, '{}', 'deadbeef', ?)`,
        )
        .run("ev_12345678", "s-v6", "2026-12-20T10:00:00Z", "Price 200", "2026-12-20T10:00:00Z");

      v6Db
        .prepare(
          `INSERT INTO clarification_sets (
             id, session_id, turn_id, payload_json, status, created_at, expires_at, answered_at, answers_json
           ) VALUES (?, ?, ?, ?, 'answered', ?, ?, ?, ?)`,
        )
        .run(
          "clr-v6",
          "s-v6",
          "turn-v6",
          JSON.stringify({
            sessionId: "s-v6",
            turnId: "turn-v6",
            questions: [
              {
                id: "q1",
                prompt: "Horizon?",
                options: [
                  { id: "short", label: "1Y", custom: false },
                  { id: "long", label: "3Y", custom: false },
                ],
                allowCustom: false,
              },
            ],
            createdAt: "2026-12-20T10:00:00.000Z",
            expiresAt: "2026-12-20T10:30:00.000Z",
          }),
          "2026-12-20T10:00:00.000Z",
          "2026-12-20T10:30:00.000Z",
          "2026-12-20T10:01:00.000Z",
          JSON.stringify([{ answerToTurnId: "turn-v6", questionId: "q1", optionId: "short" }]),
        );

      v6Db.pragma("user_version = 6");
    } finally {
      v6Db.close();
    }

    const repo = new AnchorRepository(dbPath);
    try {
      expect(repo.db.pragma("user_version", { simple: true })).toBe(7);
      expect(repo.db.pragma("foreign_key_check")).toEqual([]);

      // Trigger on research_sessions survives, proving migrateV5ToV6 did NOT rebuild legacy tables
      const sentinelTrigger = repo.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = ?")
        .get("tr_v6_no_rebuild_sentinel") as { name: string } | undefined;
      expect(sentinelTrigger?.name).toBe("tr_v6_no_rebuild_sentinel");

      // Legacy data fully preserved
      expect(repo.getSession("s-v6")?.title).toBe("V6 Apple Research");
      expect(repo.getTurn("turn-v6")?.report?.title).toBe("AAPL Report");
      expect(repo.getEvidence("s-v6", "ev_12345678")?.summary).toBe("Price 200");
      expect(repo.getLatestReportSnapshot("s-v6")?.id).toBe("snap-v6");
      expect(repo.getClarificationSet("s-v6", "turn-v6")?.status).toBe("answered");

      // New theses table works with existing v6 session/turn
      const thesis = repo.createThesis({
        symbol: "AAPL",
        name: "Apple Inc.",
        rating: "buy",
        coreClaim: "Services margin expansion supports steady EPS compounding.",
        sourceSessionId: "s-v6",
        sourceTurnId: "turn-v6",
        now: "2026-12-25T10:00:00.000Z",
      });
      expect(thesis.sourceSessionId).toBe("s-v6");
      expect(thesis.sourceTurnId).toBe("turn-v6");
      expect(repo.db.pragma("foreign_key_check")).toEqual([]);
    } finally {
      repo.close();
    }
  });

  it("TC-DB-03: rejects future schema version (v99) and closes handle safely", () => {
    const dbPath = createTempDbPath("v99-future.db");
    mkdirSync(dirname(dbPath), { recursive: true });
    const futureDb = new Database(dbPath);
    try {
      futureDb.pragma("user_version = 99");
    } finally {
      futureDb.close();
    }

    expect(() => initDatabase(dbPath)).toThrow(
      `Unsupported database schema user_version 99 (expected <= ${SCHEMA_USER_VERSION})`,
    );
  });

  it("TC-DB-04: supports theses CRUD, filtering, updated_at ordering, and corrupted JSON fallback", () => {
    const repo = new AnchorRepository(":memory:");
    try {
      const t1 = repo.createThesis({
        symbol: " aapl ",
        name: "Apple Inc.",
        rating: "buy",
        coreClaim: "Services mix drives gross margin.",
        assumptions: [{ id: "a1", text: "Services YoY > 12%", status: "pending" }],
        killCriteria: ["Services growth < 5% for two quarters"],
        baselinePrice: 220.5,
        baselineCurrency: "USD",
        now: "2026-12-20T10:00:00.000Z",
      });
      expect(t1.id).toMatch(/^thesis_[0-9a-f]{12}$/);
      expect(t1.symbol).toBe("AAPL");
      expect(t1.baselineAt).toBe("2026-12-20T10:00:00.000Z");
      expect(t1.status).toBe("active");
      expect(t1.archivedAt).toBeNull();

      const t2 = repo.createThesis({
        id: "thesis_custom_nvda",
        symbol: "NVDA",
        rating: "hold",
        coreClaim: "Data center backlog strong but valuation full.",
        baselinePrice: 135,
        baselineCurrency: "USD",
        baselineAt: "2026-12-19",
        now: "2026-12-21T10:00:00.000Z",
      });
      expect(t2.id).toBe("thesis_custom_nvda");
      expect(t2.baselineAt).toBe("2026-12-19");

      const t3 = repo.createThesis({
        symbol: "AAPL",
        rating: "neutral",
        coreClaim: "Watch hardware cycle before adding.",
        now: "2026-12-22T10:00:00.000Z",
      });
      expect(t3.baselinePrice).toBeNull();
      expect(t3.baselineCurrency).toBeNull();
      expect(t3.baselineAt).toBeNull();

      // Default ordering: updated_at DESC, created_at DESC
      expect(repo.listTheses().map((item) => item.id)).toEqual([t3.id, t2.id, t1.id]);

      // Filter by symbol (case-insensitive normalization) and status
      expect(repo.listTheses({ symbol: " aapl " }).map((item) => item.id)).toEqual([t3.id, t1.id]);
      repo.updateThesis(
        t3.id,
        { status: "archived", reviewOutcome: "lucky_profit" },
        "2026-12-23T10:00:00.000Z",
      );
      expect(repo.listTheses({ status: "active", symbol: "AAPL" }).map((item) => item.id)).toEqual([
        t1.id,
      ]);
      expect(repo.listTheses({ status: "archived" }).map((item) => item.id)).toEqual([t3.id]);

      // getThesis & missing thesis
      expect(repo.getThesis(t1.id)).toEqual(t1);
      expect(repo.getThesis("thesis_missing")).toBeNull();

      // Corrupted JSON and invalid schema in DB degrade safely to []
      repo.db
        .prepare("UPDATE theses SET assumptions_json = ?, kill_criteria_json = ? WHERE id = ?")
        .run("{not-json", "[123, null]", t1.id);
      const corrupted1 = repo.getThesis(t1.id);
      expect(corrupted1?.assumptions).toEqual([]);
      expect(corrupted1?.killCriteria).toEqual([]);

      repo.db
        .prepare("UPDATE theses SET assumptions_json = ?, kill_criteria_json = ? WHERE id = ?")
        .run(JSON.stringify([{ bad: true }]), "not-valid-json", t1.id);
      const corrupted2 = repo.getThesis(t1.id);
      expect(corrupted2?.assumptions).toEqual([]);
      expect(corrupted2?.killCriteria).toEqual([]);

      // deleteThesis
      expect(repo.deleteThesis(t2.id)).toBe(true);
      expect(repo.deleteThesis(t2.id)).toBe(false);
      expect(repo.getThesis(t2.id)).toBeNull();
    } finally {
      repo.close();
    }
  });

  it("TC-DB-05: manages archivedAt, reviewOutcome, and reviewNote across active <-> archived transitions", () => {
    const repo = new AnchorRepository(":memory:");
    try {
      expect(repo.updateThesis("missing-id", { rating: "buy" })).toBeNull();

      const created = repo.createThesis({
        symbol: "MSFT",
        name: "Microsoft",
        rating: "buy",
        coreClaim: "Azure AI workloads drive cloud re-acceleration.",
        assumptions: [{ id: "a1", text: "Azure growth > 30%", status: "pending" }],
        killCriteria: ["Azure decelerates below 25%"],
        now: "2026-12-20T09:00:00.000Z",
      });

      // Regular partial update refreshes updatedAt without setting archivedAt
      const edited = repo.updateThesis(
        created.id,
        {
          name: "Microsoft Corp.",
          rating: "hold",
          coreClaim: "Updated core claim.",
          assumptions: [{ id: "a1", text: "Azure growth > 30%", status: "confirmed" }],
          killCriteria: ["Capex ROI falls"],
        },
        "2026-12-21T09:00:00.000Z",
      );
      expect(edited?.name).toBe("Microsoft Corp.");
      expect(edited?.rating).toBe("hold");
      expect(edited?.coreClaim).toBe("Updated core claim.");
      expect(edited?.assumptions[0]?.status).toBe("confirmed");
      expect(edited?.killCriteria).toEqual(["Capex ROI falls"]);
      expect(edited?.updatedAt).toBe("2026-12-21T09:00:00.000Z");
      expect(edited?.archivedAt).toBeNull();

      // Archive sets archivedAt
      const archived = repo.updateThesis(
        created.id,
        {
          status: "archived",
          reviewOutcome: "right_logic_profit",
          reviewNote: "Thesis played out cleanly.",
        },
        "2026-12-22T09:00:00.000Z",
      );
      expect(archived?.status).toBe("archived");
      expect(archived?.archivedAt).toBe("2026-12-22T09:00:00.000Z");
      expect(archived?.reviewOutcome).toBe("right_logic_profit");
      expect(archived?.reviewNote).toBe("Thesis played out cleanly.");
      expect(archived?.updatedAt).toBe("2026-12-22T09:00:00.000Z");

      // Updating an already-archived thesis preserves original archivedAt
      const archivedEdited = repo.updateThesis(
        created.id,
        { status: "archived", reviewNote: "Added post-mortem detail." },
        "2026-12-23T09:00:00.000Z",
      );
      expect(archivedEdited?.archivedAt).toBe("2026-12-22T09:00:00.000Z");
      expect(archivedEdited?.reviewNote).toBe("Added post-mortem detail.");
      expect(archivedEdited?.updatedAt).toBe("2026-12-23T09:00:00.000Z");

      // Reactivating clears archivedAt while preserving reviewOutcome/reviewNote by default
      const reactivated = repo.updateThesis(
        created.id,
        { status: "active" },
        "2026-12-24T09:00:00.000Z",
      );
      expect(reactivated?.status).toBe("active");
      expect(reactivated?.archivedAt).toBeNull();
      expect(reactivated?.reviewOutcome).toBe("right_logic_profit");
      expect(reactivated?.reviewNote).toBe("Added post-mortem detail.");
      expect(reactivated?.updatedAt).toBe("2026-12-24T09:00:00.000Z");

      // Explicit null clears reviewOutcome & reviewNote
      const cleared = repo.updateThesis(created.id, {
        reviewOutcome: null,
        reviewNote: null,
      });
      expect(cleared?.reviewOutcome).toBeNull();
      expect(cleared?.reviewNote).toBeNull();
    } finally {
      repo.close();
    }
  });

  it("TC-DB-06: enforces ON DELETE SET NULL and tolerates missing, empty, or cross-session source references", () => {
    const repo = new AnchorRepository(":memory:");
    try {
      const sessionA = repo.createSession({
        id: "sess-a",
        title: "Session A",
        ticker: "AAPL",
        preferredAgent: "codex",
      });
      const turnA = repo.createTurn({
        id: "turn-a",
        sessionId: sessionA.id,
        prompt: "Analyze AAPL",
        agentId: "codex",
      });
      const sessionB = repo.createSession({
        id: "sess-b",
        title: "Session B",
        ticker: "NVDA",
        preferredAgent: "codex",
      });
      const turnB = repo.createTurn({
        id: "turn-b",
        sessionId: sessionB.id,
        prompt: "Analyze NVDA",
        agentId: "codex",
      });

      // 1. Non-existent sourceSessionId clears both sourceSessionId and sourceTurnId
      const missingSessionThesis = repo.createThesis({
        symbol: "AAPL",
        rating: "buy",
        coreClaim: "Orphan session reference",
        sourceSessionId: "sess-does-not-exist",
        sourceTurnId: turnA.id,
      });
      expect(missingSessionThesis.sourceSessionId).toBeNull();
      expect(missingSessionThesis.sourceTurnId).toBeNull();

      // 2. Null or empty sourceSessionId forces sourceTurnId to null
      const nullSessionThesis = repo.createThesis({
        symbol: "AAPL",
        rating: "buy",
        coreClaim: "Null session with turnId",
        sourceSessionId: null,
        sourceTurnId: turnA.id,
      });
      expect(nullSessionThesis.sourceSessionId).toBeNull();
      expect(nullSessionThesis.sourceTurnId).toBeNull();

      const emptySessionThesis = repo.createThesis({
        symbol: "AAPL",
        rating: "buy",
        coreClaim: "Empty session with turnId",
        sourceSessionId: "   ",
        sourceTurnId: turnA.id,
      });
      expect(emptySessionThesis.sourceSessionId).toBeNull();
      expect(emptySessionThesis.sourceTurnId).toBeNull();

      // 3. Cross-session sourceTurnId (turnB does not belong to sessionA) clears sourceTurnId only
      const crossSessionThesis = repo.createThesis({
        symbol: "AAPL",
        rating: "buy",
        coreClaim: "Cross-session turn reference",
        sourceSessionId: sessionA.id,
        sourceTurnId: turnB.id,
      });
      expect(crossSessionThesis.sourceSessionId).toBe(sessionA.id);
      expect(crossSessionThesis.sourceTurnId).toBeNull();

      // 4. Valid sourceSessionId + sourceTurnId -> deleting session sets both to NULL via FK
      const linkedThesis = repo.createThesis({
        symbol: "AAPL",
        rating: "buy",
        coreClaim: "Linked to sessionA and turnA",
        sourceSessionId: sessionA.id,
        sourceTurnId: turnA.id,
      });
      expect(linkedThesis.sourceSessionId).toBe(sessionA.id);
      expect(linkedThesis.sourceTurnId).toBe(turnA.id);

      expect(repo.deleteSession(sessionA.id)).toBe(true);
      const afterDelete = repo.getThesis(linkedThesis.id);
      expect(afterDelete).not.toBeNull();
      expect(afterDelete?.sourceSessionId).toBeNull();
      expect(afterDelete?.sourceTurnId).toBeNull();
      expect(repo.db.pragma("foreign_key_check")).toEqual([]);
    } finally {
      repo.close();
    }
  });
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EVIDENCE_ID_REGEX, type ReportBundle } from "@anchor/shared";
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
    try {
      expect(db1.pragma("journal_mode", { simple: true })).toBe("wal");
      expect(db1.pragma("busy_timeout", { simple: true })).toBe(5000);
      expect(db1.pragma("foreign_keys", { simple: true })).toBe(1);
      expect(db1.pragma("user_version", { simple: true })).toBe(SCHEMA_USER_VERSION);

      const tables = (
        db1
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
          )
          .all() as Array<{ name: string }>
      )
        .map((row) => row.name)
        .sort();

      expect(tables).toEqual(
        ["evidence_records", "event_log", "report_snapshots", "research_sessions"].sort(),
      );

      const indexes = (
        db1
          .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?")
          .all("idx_event_log_session_seq") as Array<{ name: string }>
      ).map((row) => row.name);
      expect(indexes).toEqual(["idx_event_log_session_seq"]);
    } finally {
      db1.close();
    }

    // Second initialization on the same file must succeed idempotently
    const db2 = initDatabase(dbPath);
    try {
      expect(db2.pragma("journal_mode", { simple: true })).toBe("wal");
      expect(db2.pragma("busy_timeout", { simple: true })).toBe(5000);
      expect(db2.pragma("foreign_keys", { simple: true })).toBe(1);
      expect(db2.pragma("user_version", { simple: true })).toBe(1);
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
      repo.saveReportSnapshot(s1.id, bundle);

      expect(repo.listEvidence(s1.id)).toHaveLength(2);
      expect(repo.getLatestReportSnapshot(s1.id)).not.toBeNull();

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

      expect(eventCount.cnt).toBe(0);
      expect(evidenceCount.cnt).toBe(0);
      expect(snapshotCount.cnt).toBe(0);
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
});

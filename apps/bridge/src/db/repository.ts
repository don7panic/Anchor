import { createHash, randomUUID } from "node:crypto";
import {
  type EvidenceId,
  type EvidenceKind,
  type EvidenceRecord,
  type ReportBundle,
  type ResearchSession,
  type SessionStatus,
  WORKBENCH_SCHEMA_VERSION,
  type WorkbenchEvent,
  reportBundleSchema,
  workbenchEventSchema,
} from "@anchor/shared";
import type Database from "better-sqlite3";
import { initDatabase } from "./schema.js";

export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export type AppendEventInput = DistributiveOmit<
  WorkbenchEvent,
  "seq" | "timestamp" | "schemaVersion"
> & {
  timestamp?: string;
  schemaVersion?: typeof WORKBENCH_SCHEMA_VERSION;
};

export interface CreateSessionInput {
  id?: string;
  title: string;
  ticker?: string | null;
  status?: SessionStatus;
  preferredAgent: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface UpdateSessionStatusOptions {
  preferredAgent?: string;
  updatedAt?: string;
}

export interface RecordEvidenceInput {
  sessionId: string;
  kind: EvidenceKind;
  source: string;
  title: string;
  url?: string | null;
  asOf: string;
  summary: string;
  rawPayload: unknown;
  createdAt?: string;
}

export interface ReportSnapshotRecord {
  id: string;
  sessionId: string;
  schemaVersion: number;
  bundle: ReportBundle;
  createdAt: string;
}

interface SessionRow {
  id: string;
  title: string;
  ticker: string | null;
  status: SessionStatus;
  preferred_agent: string;
  created_at: string;
  updated_at: string;
}

interface EventRow {
  seq: number;
  session_id: string;
  event_type: string;
  payload_json: string;
  created_at: string;
}

interface EvidenceRow {
  evidence_id: string;
  session_id: string;
  kind: EvidenceKind;
  source: string;
  title: string;
  url: string | null;
  as_of: string;
  summary: string;
  payload_json: string;
  content_hash: string;
  created_at: string;
}

interface ReportSnapshotRow {
  id: string;
  session_id: string;
  schema_version: number;
  bundle_json: string;
  created_at: string;
}

function hasToJson(value: object): value is { toJSON: () => unknown } {
  return "toJSON" in value && typeof (value as { toJSON?: unknown }).toJSON === "function";
}

export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) {
    return "null";
  }
  if (typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (hasToJson(value)) {
    return canonicalJson(value.toJSON());
  }
  if (Array.isArray(value)) {
    const items = value.map((item) => canonicalJson(item));
    return `[${items.join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const entries: string[] = [];
  for (const key of keys) {
    const entryValue = record[key];
    if (entryValue === undefined) {
      continue;
    }
    entries.push(`${JSON.stringify(key)}:${canonicalJson(entryValue)}`);
  }
  return `{${entries.join(",")}}`;
}

export function computeEvidenceHash(
  sessionId: string,
  payload: unknown,
): { evidenceId: EvidenceId; contentHash: string } {
  const canonical = canonicalJson(payload);
  const contentHash = createHash("sha256").update(`${sessionId}:${canonical}`).digest("hex");
  const evidenceId = `ev_${contentHash.slice(0, 8)}`;
  return { evidenceId, contentHash };
}

function mapSessionRow(row: SessionRow): ResearchSession {
  return {
    id: row.id,
    title: row.title,
    ticker: row.ticker,
    status: row.status,
    preferredAgent: row.preferred_agent,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapEvidenceRow(row: EvidenceRow): EvidenceRecord {
  return {
    evidenceId: row.evidence_id,
    sessionId: row.session_id,
    kind: row.kind,
    source: row.source,
    title: row.title,
    url: row.url,
    asOf: row.as_of,
    summary: row.summary,
    rawPayload: JSON.parse(row.payload_json) as unknown,
    contentHash: row.content_hash,
    createdAt: row.created_at,
  };
}

function mapEventRow(row: EventRow): WorkbenchEvent {
  const parsed = JSON.parse(row.payload_json) as Record<string, unknown>;
  return workbenchEventSchema.parse({
    ...parsed,
    seq: row.seq,
    sessionId: row.session_id,
    type: row.event_type,
    timestamp: typeof parsed.timestamp === "string" ? parsed.timestamp : row.created_at,
    schemaVersion:
      typeof parsed.schemaVersion === "number" ? parsed.schemaVersion : WORKBENCH_SCHEMA_VERSION,
  });
}

function mapReportSnapshotRow(row: ReportSnapshotRow): ReportSnapshotRecord {
  const bundle = reportBundleSchema.parse(JSON.parse(row.bundle_json) as unknown);
  return {
    id: row.id,
    sessionId: row.session_id,
    schemaVersion: row.schema_version,
    bundle,
    createdAt: row.created_at,
  };
}

export class AnchorRepository {
  readonly db: Database.Database;

  constructor(dbOrPath: string | Database.Database) {
    this.db = typeof dbOrPath === "string" ? initDatabase(dbOrPath) : dbOrPath;
  }

  createSession(input: CreateSessionInput): ResearchSession {
    const id = input.id ?? randomUUID();
    const status: SessionStatus = input.status ?? "IDLE";
    const now = new Date().toISOString();
    const createdAt = input.createdAt ?? now;
    const updatedAt = input.updatedAt ?? createdAt;
    const ticker = input.ticker ?? null;

    this.db
      .prepare(
        `INSERT INTO research_sessions (
          id, title, ticker, status, preferred_agent, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.title, ticker, status, input.preferredAgent, createdAt, updatedAt);

    return {
      id,
      title: input.title,
      ticker,
      status,
      preferredAgent: input.preferredAgent,
      createdAt,
      updatedAt,
    };
  }

  getSession(id: string): ResearchSession | null {
    const row = this.db
      .prepare(
        `SELECT id, title, ticker, status, preferred_agent, created_at, updated_at
         FROM research_sessions
         WHERE id = ?`,
      )
      .get(id) as SessionRow | undefined;

    return row ? mapSessionRow(row) : null;
  }

  listSessions(): ResearchSession[] {
    const rows = this.db
      .prepare(
        `SELECT id, title, ticker, status, preferred_agent, created_at, updated_at
         FROM research_sessions
         ORDER BY updated_at DESC, created_at DESC`,
      )
      .all() as SessionRow[];

    return rows.map(mapSessionRow);
  }

  updateSessionStatus(
    id: string,
    status: SessionStatus,
    options?: UpdateSessionStatusOptions,
  ): ResearchSession | null {
    const updatedAt = options?.updatedAt ?? new Date().toISOString();
    const result =
      options?.preferredAgent !== undefined
        ? this.db
            .prepare(
              `UPDATE research_sessions
               SET status = ?, preferred_agent = ?, updated_at = ?
               WHERE id = ?`,
            )
            .run(status, options.preferredAgent, updatedAt, id)
        : this.db
            .prepare(
              `UPDATE research_sessions
               SET status = ?, updated_at = ?
               WHERE id = ?`,
            )
            .run(status, updatedAt, id);

    if (result.changes === 0) {
      return null;
    }
    return this.getSession(id);
  }

  deleteSession(id: string): boolean {
    const result = this.db.prepare("DELETE FROM research_sessions WHERE id = ?").run(id);
    return result.changes > 0;
  }

  reconcileInterruptedSessions(now?: string): number {
    const updatedAt = now ?? new Date().toISOString();
    const result = this.db
      .prepare(
        `UPDATE research_sessions
         SET status = 'INTERRUPTED', updated_at = ?
         WHERE status = 'RUNNING'`,
      )
      .run(updatedAt);
    return result.changes;
  }

  appendEvent(event: AppendEventInput): WorkbenchEvent {
    const timestamp = event.timestamp ?? new Date().toISOString();
    const schemaVersion = event.schemaVersion ?? WORKBENCH_SCHEMA_VERSION;
    const envelope = {
      ...event,
      timestamp,
      schemaVersion,
    };

    const result = this.db
      .prepare(
        `INSERT INTO event_log (session_id, event_type, payload_json, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(event.sessionId, event.type, JSON.stringify(envelope), timestamp);

    const seq = Number(result.lastInsertRowid);
    return workbenchEventSchema.parse({
      ...envelope,
      seq,
    });
  }

  listEventsAfter(sessionId: string, lastSeq = 0): WorkbenchEvent[] {
    const rows = this.db
      .prepare(
        `SELECT seq, session_id, event_type, payload_json, created_at
         FROM event_log
         WHERE session_id = ? AND seq > ?
         ORDER BY seq ASC`,
      )
      .all(sessionId, lastSeq) as EventRow[];

    return rows.map(mapEventRow);
  }

  recordEvidence(input: RecordEvidenceInput): EvidenceRecord {
    const { evidenceId, contentHash } = computeEvidenceHash(input.sessionId, input.rawPayload);
    const createdAt = input.createdAt ?? new Date().toISOString();
    const payloadJson =
      input.rawPayload === undefined ? "null" : (JSON.stringify(input.rawPayload) ?? "null");
    const url = input.url ?? null;

    this.db
      .prepare(
        `INSERT OR IGNORE INTO evidence_records (
          evidence_id, session_id, kind, source, title, url, as_of,
          summary, payload_json, content_hash, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        evidenceId,
        input.sessionId,
        input.kind,
        input.source,
        input.title,
        url,
        input.asOf,
        input.summary,
        payloadJson,
        contentHash,
        createdAt,
      );

    const stored = this.getEvidence(input.sessionId, evidenceId);
    if (!stored) {
      throw new Error(`Failed to persist evidence ${evidenceId} for session ${input.sessionId}`);
    }
    return stored;
  }

  getEvidence(sessionId: string, evidenceId: string): EvidenceRecord | null {
    const row = this.db
      .prepare(
        `SELECT evidence_id, session_id, kind, source, title, url, as_of,
                summary, payload_json, content_hash, created_at
         FROM evidence_records
         WHERE session_id = ? AND evidence_id = ?`,
      )
      .get(sessionId, evidenceId) as EvidenceRow | undefined;

    return row ? mapEvidenceRow(row) : null;
  }

  listEvidence(sessionId: string): EvidenceRecord[] {
    const rows = this.db
      .prepare(
        `SELECT evidence_id, session_id, kind, source, title, url, as_of,
                summary, payload_json, content_hash, created_at
         FROM evidence_records
         WHERE session_id = ?
         ORDER BY created_at ASC, evidence_id ASC`,
      )
      .all(sessionId) as EvidenceRow[];

    return rows.map(mapEvidenceRow);
  }

  saveReportSnapshot(
    sessionId: string,
    bundle: ReportBundle,
    options?: { id?: string; createdAt?: string },
  ): ReportSnapshotRecord {
    const validated = reportBundleSchema.parse(bundle);
    const id = options?.id ?? randomUUID();
    const createdAt = options?.createdAt ?? new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO report_snapshots (id, session_id, schema_version, bundle_json, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(id, sessionId, validated.schemaVersion, JSON.stringify(validated), createdAt);

    return {
      id,
      sessionId,
      schemaVersion: validated.schemaVersion,
      bundle: validated,
      createdAt,
    };
  }

  getLatestReportSnapshot(sessionId: string): ReportSnapshotRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, session_id, schema_version, bundle_json, created_at
         FROM report_snapshots
         WHERE session_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`,
      )
      .get(sessionId) as ReportSnapshotRow | undefined;

    return row ? mapReportSnapshotRow(row) : null;
  }

  close(): void {
    if (this.db.open) {
      this.db.close();
    }
  }
}

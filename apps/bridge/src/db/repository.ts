import { createHash, randomUUID } from "node:crypto";
import {
  type ClarificationAnswer,
  type ClarificationBatchAnswer,
  type ClarificationQuestion,
  type ClarificationSet,
  DEFAULT_RESEARCH_PREFERENCE,
  type EvidenceId,
  type EvidenceKind,
  type EvidenceRecord,
  type ModelSelection,
  type ReportBundle,
  type ResearchMode,
  type ResearchPreference,
  type ResearchSession,
  type SessionStatus,
  type SessionTurn,
  type SessionTurnStatus,
  type ThesisAssumption,
  type ThesisRating,
  type ThesisRecord,
  type ThesisReviewOutcome,
  type ThesisStatus,
  type UpdateThesisRequest,
  WORKBENCH_SCHEMA_VERSION,
  type WorkbenchEvent,
  clarificationAnswerSchema,
  clarificationBatchAnswerSchema,
  clarificationSetSchema,
  reportBundleSchema,
  researchPreferenceSchema,
  thesisSchema,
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

export interface CreateTurnInput {
  id?: string;
  sessionId: string;
  prompt: string;
  mode?: ResearchMode;
  agentId: string;
  skillId?: string | null;
  approvedPlanTurnId?: string | null;
  plainLanguage?: boolean;
  status?: SessionTurnStatus;
  createdAt?: string;
}

export interface UpdateTurnStatusOptions {
  reportSnapshotId?: string | null;
  completedAt?: string | null;
}

export interface ListThesesFilters {
  status?: ThesisStatus;
  symbol?: string;
}

export interface CreateThesisInput {
  id?: string;
  symbol: string;
  name?: string | null | undefined;
  rating: ThesisRating;
  coreClaim: string;
  assumptions?: ThesisAssumption[];
  killCriteria?: string[];
  baselinePrice?: number | null | undefined;
  baselineCurrency?: ThesisRecord["baselineCurrency"] | undefined;
  baselineAt?: string | null | undefined;
  sourceSessionId?: string | null | undefined;
  sourceTurnId?: string | null | undefined;
  now?: string;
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

interface SessionTurnRow {
  requested_config: string | null;
  actual_config: string | null;
  plain_language: number;
  id: string;
  session_id: string;
  turn_index: number;
  prompt: string;
  mode: ResearchMode;
  agent_id: string;
  skill_id: string | null;
  approved_plan_turn_id: string | null;
  status: SessionTurnStatus;
  report_snapshot_id: string | null;
  report_bundle_json: string | null;
  created_at: string;
  completed_at: string | null;
}

interface ClarificationSetRow {
  id: string;
  session_id: string;
  turn_id: string;
  payload_json: string;
  status: "created" | "pending" | "answered" | "cancelled";
  answered_at: string | null;
  expires_at: string | null;
  answers_json?: string | null;
}

interface ThesisRow {
  id: string;
  symbol: string;
  name: string | null;
  rating: ThesisRating;
  core_claim: string;
  assumptions_json: string;
  kill_criteria_json: string;
  baseline_price: number | null;
  baseline_currency: ThesisRecord["baselineCurrency"];
  baseline_at: string | null;
  source_session_id: string | null;
  source_turn_id: string | null;
  status: ThesisStatus;
  review_outcome: ThesisReviewOutcome | null;
  review_note: string | null;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

function isClarificationExpired(expiresAt: string | null, nowMs: number): boolean {
  if (expiresAt === null) {
    return true;
  }
  const parsed = Date.parse(expiresAt);
  return Number.isNaN(parsed) || parsed <= nowMs;
}

function validateAnswerAgainstQuestion(
  question: ClarificationQuestion,
  answer: { optionId?: string | undefined; customText?: string | undefined },
): void {
  if (answer.optionId === undefined && answer.customText === undefined) {
    throw new Error("Clarification answer must include optionId or customText");
  }
  const selectedOption =
    answer.optionId !== undefined
      ? question.options.find((option) => option.id === answer.optionId)
      : undefined;
  if (answer.optionId !== undefined && !selectedOption) {
    throw new Error("Clarification option not found");
  }
  if (
    answer.customText !== undefined &&
    question.allowCustom !== true &&
    selectedOption?.custom !== true
  ) {
    throw new Error("Custom clarification text is not allowed");
  }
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

function mapTurnRow(row: SessionTurnRow): SessionTurn {
  const report =
    row.report_bundle_json !== null
      ? reportBundleSchema.parse(JSON.parse(row.report_bundle_json) as unknown)
      : null;

  return {
    id: row.id,
    sessionId: row.session_id,
    turnIndex: row.turn_index,
    prompt: row.prompt,
    mode: row.mode,
    agentId: row.agent_id,
    skillId: row.skill_id,
    ...(row.approved_plan_turn_id ? { approvedPlanTurnId: row.approved_plan_turn_id } : {}),
    status: row.status,
    report,
    createdAt: row.created_at,
    completedAt: row.completed_at,
    ...(row.requested_config ? { requestedConfig: JSON.parse(row.requested_config) } : {}),
    ...(row.actual_config ? { actualConfig: JSON.parse(row.actual_config) } : {}),
    ...(row.plain_language === 1 ? { plainLanguage: true } : {}),
  };
}

function parseAssumptionsJson(raw: string): ThesisAssumption[] {
  try {
    const parsed = thesisSchema.shape.assumptions.safeParse(JSON.parse(raw) as unknown);
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function parseKillCriteriaJson(raw: string): string[] {
  try {
    const parsed = thesisSchema.shape.killCriteria.safeParse(JSON.parse(raw) as unknown);
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function mapThesisRow(row: ThesisRow): ThesisRecord {
  return {
    id: row.id,
    symbol: row.symbol,
    name: row.name,
    rating: row.rating,
    coreClaim: row.core_claim,
    assumptions: parseAssumptionsJson(row.assumptions_json),
    killCriteria: parseKillCriteriaJson(row.kill_criteria_json),
    baselinePrice: row.baseline_price,
    baselineCurrency: row.baseline_currency,
    baselineAt: row.baseline_at,
    sourceSessionId: row.source_session_id,
    sourceTurnId: row.source_turn_id,
    status: row.status,
    reviewOutcome: row.review_outcome,
    reviewNote: row.review_note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at,
  };
}

export class AnchorRepository {
  readonly db: Database.Database;

  constructor(dbOrPath: string | Database.Database) {
    this.db = typeof dbOrPath === "string" ? initDatabase(dbOrPath) : dbOrPath;
  }

  private readSetting(key: string): string | undefined {
    return (
      this.db.prepare("SELECT value FROM product_settings WHERE key = ?").get(key) as
        | { value: string }
        | undefined
    )?.value;
  }

  private writeSetting(key: string, value: string): void {
    this.db
      .prepare(
        "INSERT INTO product_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, value);
  }

  isEngineEnabled(agentId: string): boolean {
    return (
      (agentId === "codex" || agentId === "agy") &&
      (this.readSetting(`engine:${agentId}`) ?? String(agentId === "codex")) === "true"
    );
  }

  setEngineEnabled(agentId: string, enabled: boolean): void {
    if (agentId !== "codex" && agentId !== "agy") throw new Error("Unknown engine");
    this.writeSetting(`engine:${agentId}`, String(enabled));
  }

  getPreference(): ResearchPreference {
    const value = this.readSetting("preference");
    return value === undefined
      ? DEFAULT_RESEARCH_PREFERENCE
      : researchPreferenceSchema.parse(JSON.parse(value));
  }

  setPreference(value: ResearchPreference): void {
    this.writeSetting("preference", JSON.stringify(researchPreferenceSchema.parse(value)));
  }

  setTurnConfig(id: string, requested: ModelSelection): void {
    this.db
      .prepare("UPDATE session_turns SET requested_config = ?, actual_config = NULL WHERE id = ?")
      .run(JSON.stringify(requested), id);
  }

  confirmTurnConfig(id: string, actual: NonNullable<SessionTurn["actualConfig"]>): void {
    this.db
      .prepare("UPDATE session_turns SET actual_config = ? WHERE id = ?")
      .run(JSON.stringify(actual), id);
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
    const parsedNowMs = Date.parse(updatedAt);
    const effectiveNowMs = Number.isNaN(parsedNowMs) ? Date.now() : parsedNowMs;

    const reconcileTx = this.db.transaction((): number => {
      const sessionResult = this.db
        .prepare(
          `UPDATE research_sessions
           SET status = 'INTERRUPTED', updated_at = ?
           WHERE status = 'RUNNING'`,
        )
        .run(updatedAt);

      this.db
        .prepare(
          `UPDATE session_turns
           SET status = 'INTERRUPTED', completed_at = COALESCE(completed_at, ?)
           WHERE status = 'RUNNING'`,
        )
        .run(updatedAt);

      let expiredClarificationSessions = 0;
      const awaitingRows = this.db
        .prepare("SELECT id FROM research_sessions WHERE status = 'AWAITING_CLARIFICATION'")
        .all() as Array<{ id: string }>;

      for (const row of awaitingRows) {
        if (this.getPendingClarification(row.id, effectiveNowMs) === null) {
          this.db
            .prepare(
              `UPDATE research_sessions
               SET status = 'INTERRUPTED', updated_at = ?
               WHERE id = ? AND status = 'AWAITING_CLARIFICATION'`,
            )
            .run(updatedAt, row.id);
          this.db
            .prepare(
              `UPDATE session_turns
               SET status = 'INTERRUPTED', completed_at = COALESCE(completed_at, ?)
               WHERE session_id = ? AND status = 'AWAITING_CLARIFICATION'`,
            )
            .run(updatedAt, row.id);
          expiredClarificationSessions += 1;
        }
      }

      return sessionResult.changes + expiredClarificationSessions;
    });

    return reconcileTx();
  }

  createTurn(input: CreateTurnInput): SessionTurn {
    const id = input.id ?? randomUUID();
    const mode: ResearchMode = input.mode ?? "auto";
    const skillId = input.skillId ?? null;
    const status: SessionTurnStatus = input.status ?? "RUNNING";
    const createdAt = input.createdAt ?? new Date().toISOString();

    const insertTx = this.db.transaction((): number => {
      const maxRow = this.db
        .prepare(
          `SELECT COALESCE(MAX(turn_index), 0) AS max_index
           FROM session_turns
           WHERE session_id = ?`,
        )
        .get(input.sessionId) as { max_index: number };

      const nextIndex = maxRow.max_index + 1;

      this.db
        .prepare(
          `INSERT INTO session_turns (
            id, session_id, turn_index, prompt, mode, agent_id, skill_id,
            approved_plan_turn_id, plain_language, status, report_snapshot_id, created_at, completed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL)`,
        )
        .run(
          id,
          input.sessionId,
          nextIndex,
          input.prompt,
          mode,
          input.agentId,
          skillId,
          input.approvedPlanTurnId ?? null,
          input.plainLanguage === true ? 1 : 0,
          status,
          createdAt,
        );

      return nextIndex;
    });

    const turnIndex = insertTx();

    return {
      id,
      sessionId: input.sessionId,
      turnIndex,
      prompt: input.prompt,
      mode,
      agentId: input.agentId,
      skillId,
      ...(input.approvedPlanTurnId ? { approvedPlanTurnId: input.approvedPlanTurnId } : {}),
      ...(input.plainLanguage === true ? { plainLanguage: true } : {}),
      status,
      report: null,
      createdAt,
      completedAt: null,
    };
  }

  getTurn(id: string): SessionTurn | null {
    const row = this.db
      .prepare(
        `SELECT t.id, t.session_id, t.turn_index, t.prompt, t.mode, t.agent_id,
                t.skill_id, t.approved_plan_turn_id, t.status, t.report_snapshot_id, rs.bundle_json AS report_bundle_json,
                t.created_at, t.completed_at, t.requested_config, t.actual_config, t.plain_language
         FROM session_turns t
         LEFT JOIN report_snapshots rs ON rs.id = t.report_snapshot_id
         WHERE t.id = ?`,
      )
      .get(id) as SessionTurnRow | undefined;

    return row ? mapTurnRow(row) : null;
  }

  listTurns(sessionId: string): SessionTurn[] {
    const rows = this.db
      .prepare(
        `SELECT t.id, t.session_id, t.turn_index, t.prompt, t.mode, t.agent_id,
                t.skill_id, t.approved_plan_turn_id, t.status, t.report_snapshot_id, rs.bundle_json AS report_bundle_json,
                t.created_at, t.completed_at, t.requested_config, t.actual_config, t.plain_language
         FROM session_turns t
         LEFT JOIN report_snapshots rs ON rs.id = t.report_snapshot_id
         WHERE t.session_id = ?
         ORDER BY t.turn_index ASC`,
      )
      .all(sessionId) as SessionTurnRow[];

    return rows.map(mapTurnRow);
  }

  getLatestTurn(sessionId: string): SessionTurn | null {
    const row = this.db
      .prepare(
        `SELECT t.id, t.session_id, t.turn_index, t.prompt, t.mode, t.agent_id,
                t.skill_id, t.approved_plan_turn_id, t.status, t.report_snapshot_id, rs.bundle_json AS report_bundle_json,
                t.created_at, t.completed_at, t.requested_config, t.actual_config, t.plain_language
         FROM session_turns t
         LEFT JOIN report_snapshots rs ON rs.id = t.report_snapshot_id
         WHERE t.session_id = ?
         ORDER BY t.turn_index DESC
         LIMIT 1`,
      )
      .get(sessionId) as SessionTurnRow | undefined;

    return row ? mapTurnRow(row) : null;
  }

  createClarificationSet(input: ClarificationSet): ClarificationSet {
    const set = clarificationSetSchema.parse(input);

    this.db
      .prepare(
        `INSERT INTO clarification_sets (
          id, session_id, turn_id, payload_json, status, created_at, expires_at
        ) VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(
        randomUUID(),
        set.sessionId,
        set.turnId,
        JSON.stringify(set),
        set.createdAt,
        set.expiresAt,
      );

    return set;
  }

  getClarificationSet(
    sessionId: string,
    turnId: string,
  ):
    | (ClarificationSet & { status: ClarificationSetRow["status"]; answeredAt: string | null })
    | null {
    const row = this.db
      .prepare(
        `SELECT session_id, turn_id, payload_json, status, answered_at
         FROM clarification_sets
         WHERE session_id = ? AND turn_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`,
      )
      .get(sessionId, turnId) as ClarificationSetRow | undefined;

    if (!row || row.session_id !== sessionId) {
      return null;
    }

    const set = clarificationSetSchema.parse(JSON.parse(row.payload_json) as unknown);
    return { ...set, status: row.status, answeredAt: row.answered_at };
  }

  getPendingClarification(sessionId: string, nowMs = Date.now()): ClarificationSet | null {
    const row = this.db
      .prepare(
        `SELECT id, session_id, turn_id, payload_json, status, answered_at, expires_at
         FROM clarification_sets
         WHERE session_id = ? AND status = 'pending'
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`,
      )
      .get(sessionId) as ClarificationSetRow | undefined;

    if (!row || row.session_id !== sessionId || isClarificationExpired(row.expires_at, nowMs)) {
      return null;
    }

    return clarificationSetSchema.parse(JSON.parse(row.payload_json) as unknown);
  }

  reconcileExpiredClarification(sessionId: string, nowMs = Date.now()): boolean {
    const reconcileTx = this.db.transaction((): boolean => {
      const session = this.db
        .prepare("SELECT status FROM research_sessions WHERE id = ?")
        .get(sessionId) as { status: SessionStatus } | undefined;

      if (!session || session.status !== "AWAITING_CLARIFICATION") {
        return false;
      }

      if (this.getPendingClarification(sessionId, nowMs) !== null) {
        return false;
      }

      const updatedAt = new Date(nowMs).toISOString();
      this.db
        .prepare(
          `UPDATE research_sessions
           SET status = 'INTERRUPTED', updated_at = ?
           WHERE id = ? AND status = 'AWAITING_CLARIFICATION'`,
        )
        .run(updatedAt, sessionId);

      this.db
        .prepare(
          `UPDATE session_turns
           SET status = 'INTERRUPTED', completed_at = COALESCE(completed_at, ?)
           WHERE session_id = ? AND status = 'AWAITING_CLARIFICATION'`,
        )
        .run(updatedAt, sessionId);

      return true;
    });

    return reconcileTx();
  }

  cancelPendingClarification(sessionId: string): number {
    const result = this.db
      .prepare(
        `UPDATE clarification_sets
         SET status = 'cancelled'
         WHERE session_id = ? AND status = 'pending'`,
      )
      .run(sessionId);

    return result.changes;
  }

  answerClarification(
    sessionId: string,
    answer: ClarificationAnswer,
    nowMs = Date.now(),
  ): { set: ClarificationSet; answer: ClarificationAnswer } {
    const parsedAnswer = clarificationAnswerSchema.parse(answer);
    const answerTx = this.db.transaction(
      (): { set: ClarificationSet; answer: ClarificationAnswer } => {
        const row = this.db
          .prepare(
            `SELECT id, session_id, turn_id, payload_json, status, answered_at, expires_at
             FROM clarification_sets
             WHERE turn_id = ?
             ORDER BY created_at DESC, rowid DESC
             LIMIT 1`,
          )
          .get(parsedAnswer.answerToTurnId) as ClarificationSetRow | undefined;

        if (!row) {
          throw new Error("Clarification set not found");
        }
        if (row.session_id !== sessionId) {
          throw new Error("Clarification set belongs to another session");
        }
        if (row.status !== "pending") {
          throw new Error("Clarification set is not pending");
        }
        if (isClarificationExpired(row.expires_at, nowMs)) {
          throw new Error("Clarification set has expired");
        }

        const set = clarificationSetSchema.parse(JSON.parse(row.payload_json) as unknown);
        if (set.questions.length > 1) {
          throw new Error("All clarification questions must be answered together");
        }

        const question = set.questions.find(
          (candidate) => candidate.id === parsedAnswer.questionId,
        );
        if (!question) {
          throw new Error("Clarification question not found");
        }

        validateAnswerAgainstQuestion(question, parsedAnswer);

        const result = this.db
          .prepare(
            `UPDATE clarification_sets
             SET status = 'answered', answered_at = ?, answers_json = ?
             WHERE id = ? AND status = 'pending'`,
          )
          .run(new Date(nowMs).toISOString(), JSON.stringify([parsedAnswer]), row.id);

        if (result.changes !== 1) {
          throw new Error("Clarification set could not be answered");
        }

        return { set, answer: parsedAnswer };
      },
    );

    return answerTx();
  }

  answerClarificationBatch(
    sessionId: string,
    batch: ClarificationBatchAnswer,
    nowMs = Date.now(),
  ): { set: ClarificationSet; answers: ClarificationAnswer[] } {
    const parsedBatch = clarificationBatchAnswerSchema.parse(batch);
    const answerTx = this.db.transaction(
      (): { set: ClarificationSet; answers: ClarificationAnswer[] } => {
        const row = this.db
          .prepare(
            `SELECT id, session_id, turn_id, payload_json, status, answered_at, expires_at
             FROM clarification_sets
             WHERE turn_id = ?
             ORDER BY created_at DESC, rowid DESC
             LIMIT 1`,
          )
          .get(parsedBatch.answerToTurnId) as ClarificationSetRow | undefined;

        if (!row) {
          throw new Error("Clarification set not found");
        }
        if (row.session_id !== sessionId) {
          throw new Error("Clarification set belongs to another session");
        }
        if (row.status !== "pending") {
          throw new Error("Clarification set is not pending");
        }
        if (isClarificationExpired(row.expires_at, nowMs)) {
          throw new Error("Clarification set has expired");
        }

        const set = clarificationSetSchema.parse(JSON.parse(row.payload_json) as unknown);
        const answerByQuestionId = new Map<string, (typeof parsedBatch.answers)[number]>();
        for (const item of parsedBatch.answers) {
          if (answerByQuestionId.has(item.questionId)) {
            throw new Error(`Duplicate clarification answer for question "${item.questionId}"`);
          }
          if (!set.questions.some((candidate) => candidate.id === item.questionId)) {
            throw new Error("Clarification question not found");
          }
          answerByQuestionId.set(item.questionId, item);
        }

        if (answerByQuestionId.size !== set.questions.length) {
          throw new Error("All clarification questions must be answered together");
        }

        const normalizedAnswers: ClarificationAnswer[] = [];
        for (const question of set.questions) {
          const item = answerByQuestionId.get(question.id);
          if (!item) {
            throw new Error("All clarification questions must be answered together");
          }
          validateAnswerAgainstQuestion(question, item);
          normalizedAnswers.push(
            clarificationAnswerSchema.parse({
              answerToTurnId: parsedBatch.answerToTurnId,
              questionId: item.questionId,
              ...(item.optionId !== undefined ? { optionId: item.optionId } : {}),
              ...(item.customText !== undefined ? { customText: item.customText } : {}),
            }),
          );
        }

        const result = this.db
          .prepare(
            `UPDATE clarification_sets
             SET status = 'answered', answered_at = ?, answers_json = ?
             WHERE id = ? AND status = 'pending'`,
          )
          .run(new Date(nowMs).toISOString(), JSON.stringify(normalizedAnswers), row.id);

        if (result.changes !== 1) {
          throw new Error("Clarification set could not be answered");
        }

        return { set, answers: normalizedAnswers };
      },
    );

    return answerTx();
  }

  updateTurnStatus(
    id: string,
    status: SessionTurnStatus,
    options?: UpdateTurnStatusOptions,
  ): SessionTurn | null {
    const completedAt =
      options?.completedAt !== undefined
        ? options.completedAt
        : status === "RUNNING" || status === "AWAITING_CLARIFICATION"
          ? null
          : new Date().toISOString();

    const result =
      options?.reportSnapshotId !== undefined
        ? this.db
            .prepare(
              `UPDATE session_turns
               SET status = ?, report_snapshot_id = ?, completed_at = ?
               WHERE id = ?`,
            )
            .run(status, options.reportSnapshotId, completedAt, id)
        : this.db
            .prepare(
              `UPDATE session_turns
               SET status = ?, completed_at = ?
               WHERE id = ?`,
            )
            .run(status, completedAt, id);

    if (result.changes === 0) {
      return null;
    }
    return this.getTurn(id);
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

  listTheses(filters?: ListThesesFilters): ThesisRecord[] {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filters?.status !== undefined) {
      conditions.push("status = ?");
      params.push(filters.status);
    }
    const normalizedSymbol = filters?.symbol?.trim().toUpperCase();
    if (normalizedSymbol) {
      conditions.push("symbol = ?");
      params.push(normalizedSymbol);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT id, symbol, name, rating, core_claim, assumptions_json, kill_criteria_json,
                baseline_price, baseline_currency, baseline_at, source_session_id, source_turn_id,
                status, review_outcome, review_note, created_at, updated_at, archived_at
         FROM theses
         ${whereClause}
         ORDER BY updated_at DESC, created_at DESC`,
      )
      .all(...params) as ThesisRow[];

    return rows.map(mapThesisRow);
  }

  getThesis(id: string): ThesisRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, symbol, name, rating, core_claim, assumptions_json, kill_criteria_json,
                baseline_price, baseline_currency, baseline_at, source_session_id, source_turn_id,
                status, review_outcome, review_note, created_at, updated_at, archived_at
         FROM theses
         WHERE id = ?`,
      )
      .get(id) as ThesisRow | undefined;

    return row ? mapThesisRow(row) : null;
  }

  createThesis(input: CreateThesisInput): ThesisRecord {
    const id = input.id ?? `thesis_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const now = input.now ?? new Date().toISOString();
    const symbol = input.symbol.trim().toUpperCase();
    const name = input.name ?? null;
    const assumptions = input.assumptions ?? [];
    const killCriteria = input.killCriteria ?? [];
    const baselinePrice = input.baselinePrice ?? null;
    const baselineCurrency = input.baselineCurrency ?? null;
    const baselineAt =
      input.baselineAt ?? (baselinePrice !== null && baselineCurrency !== null ? now : null);

    let resolvedSessionId: string | null = null;
    let resolvedTurnId: string | null = null;

    const rawSessionId = input.sourceSessionId?.trim() || null;
    const rawTurnId = input.sourceTurnId?.trim() || null;

    if (rawSessionId !== null) {
      const sessionExists = this.db
        .prepare("SELECT 1 FROM research_sessions WHERE id = ?")
        .get(rawSessionId);
      if (sessionExists !== undefined) {
        resolvedSessionId = rawSessionId;
        if (rawTurnId !== null) {
          const turnExists = this.db
            .prepare("SELECT 1 FROM session_turns WHERE id = ? AND session_id = ?")
            .get(rawTurnId, rawSessionId);
          if (turnExists !== undefined) {
            resolvedTurnId = rawTurnId;
          }
        }
      }
    }

    this.db
      .prepare(
        `INSERT INTO theses (
          id, symbol, name, rating, core_claim, assumptions_json, kill_criteria_json,
          baseline_price, baseline_currency, baseline_at, source_session_id, source_turn_id,
          status, review_outcome, review_note, created_at, updated_at, archived_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, NULL, ?, ?, NULL)`,
      )
      .run(
        id,
        symbol,
        name,
        input.rating,
        input.coreClaim,
        JSON.stringify(assumptions),
        JSON.stringify(killCriteria),
        baselinePrice,
        baselineCurrency,
        baselineAt,
        resolvedSessionId,
        resolvedTurnId,
        now,
        now,
      );

    return {
      id,
      symbol,
      name,
      rating: input.rating,
      coreClaim: input.coreClaim,
      assumptions,
      killCriteria,
      baselinePrice,
      baselineCurrency,
      baselineAt,
      sourceSessionId: resolvedSessionId,
      sourceTurnId: resolvedTurnId,
      status: "active",
      reviewOutcome: null,
      reviewNote: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
    };
  }

  updateThesis(id: string, patch: UpdateThesisRequest, now?: string): ThesisRecord | null {
    const updateTx = this.db.transaction((): ThesisRecord | null => {
      const existing = this.getThesis(id);
      if (!existing) {
        return null;
      }

      const updatedAt = now ?? new Date().toISOString();
      const nextStatus = patch.status ?? existing.status;
      let nextArchivedAt = existing.archivedAt;
      if (patch.status === "archived" && existing.status !== "archived") {
        nextArchivedAt = updatedAt;
      } else if (patch.status === "active") {
        nextArchivedAt = null;
      }

      const nextName = patch.name !== undefined ? patch.name : existing.name;
      const nextRating = patch.rating ?? existing.rating;
      const nextCoreClaim = patch.coreClaim ?? existing.coreClaim;
      const nextAssumptions = patch.assumptions ?? existing.assumptions;
      const nextKillCriteria = patch.killCriteria ?? existing.killCriteria;
      const nextReviewOutcome =
        patch.reviewOutcome !== undefined ? patch.reviewOutcome : existing.reviewOutcome;
      const nextReviewNote =
        patch.reviewNote !== undefined ? patch.reviewNote : existing.reviewNote;

      this.db
        .prepare(
          `UPDATE theses
           SET name = ?, rating = ?, core_claim = ?, assumptions_json = ?, kill_criteria_json = ?,
               status = ?, review_outcome = ?, review_note = ?, updated_at = ?, archived_at = ?
           WHERE id = ?`,
        )
        .run(
          nextName,
          nextRating,
          nextCoreClaim,
          JSON.stringify(nextAssumptions),
          JSON.stringify(nextKillCriteria),
          nextStatus,
          nextReviewOutcome,
          nextReviewNote,
          updatedAt,
          nextArchivedAt,
          id,
        );

      return {
        ...existing,
        name: nextName,
        rating: nextRating,
        coreClaim: nextCoreClaim,
        assumptions: nextAssumptions,
        killCriteria: nextKillCriteria,
        status: nextStatus,
        reviewOutcome: nextReviewOutcome,
        reviewNote: nextReviewNote,
        updatedAt,
        archivedAt: nextArchivedAt,
      };
    });

    return updateTx();
  }

  deleteThesis(id: string): boolean {
    const result = this.db.prepare("DELETE FROM theses WHERE id = ?").run(id);
    return result.changes > 0;
  }

  close(): void {
    if (this.db.open) {
      this.db.close();
    }
  }
}

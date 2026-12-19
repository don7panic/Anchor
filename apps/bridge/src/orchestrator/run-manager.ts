import {
  type EvidenceRecord,
  type NormalizedErrorCode,
  type ReportBundle,
  type ResearchMode,
  type SessionTurn,
  type SpecialistRole,
  WORKBENCH_SCHEMA_VERSION,
  type WorkbenchEvent,
  citationsOf,
} from "@anchor/shared";
import {
  type LocalAgentProfile,
  classifyAgentError,
  loadAgentProfiles,
} from "../acp/agent-profiles.js";
import {
  type AcpRunResult,
  AcpRunnerError,
  AcpSessionRunner,
  type AcpSessionRunnerOptions,
  DEFAULT_SHUTDOWN_GRACE_MS,
} from "../acp/session-runner.js";
import {
  type AttachedEvidenceItem,
  type MainPromptSkill,
  buildMainSystemPrompt,
  buildSpecialistPrompt,
} from "../agents/prompts.js";
import { SPECIALISTS, getSpecialist } from "../agents/specialists.js";
import type { AnchorRepository, AppendEventInput } from "../db/repository.js";
import type {
  AnchorMcpHttpServer,
  McpDataSourceErrorEvent,
  McpToolCalledEvent,
  RunAgentRequest,
  RunAgentResult,
} from "../mcp/server.js";
import { listSkillSummaries, loadCatalogSkill } from "../skills/loader.js";

export const DEFAULT_RUN_TIMEOUT_MS = 10 * 60 * 1000;
export const DEFAULT_MAX_TOOL_CALLS = 30;
export const MAX_PRIOR_EVIDENCE_MANIFEST_BYTES = 4096;
export const MAX_PRIOR_TURNS_CONTEXT_BYTES = 2048;
export const DEFAULT_SKILL_ID = "equity-full-analysis";
export const DEFAULT_SPECIALIST_MAX_CONCURRENCY = 2;
export const DEFAULT_SPECIALIST_TIMEOUT_MS = 3 * 60 * 1000;
export const DEFAULT_SPECIALIST_MAX_TOOL_CALLS = 15;
export const MAX_SPECIALIST_BRIEF_CHARS = 240;

const EVIDENCE_ID_GLOBAL_RE = /\bev_[0-9a-f]{8}\b/g;

export interface AcpSessionRunnerLike {
  run(prompt: string): Promise<AcpRunResult>;
  terminate(): Promise<void>;
}

export interface RunManagerOptions {
  repository: AnchorRepository;
  mcpServer: AnchorMcpHttpServer;
  agentProfiles?: readonly LocalAgentProfile[];
  agentsConfigPath?: string;
  skillsDir?: string;
  defaultSkillId?: string;
  runTimeoutMs?: number;
  maxToolCalls?: number;
  specialistMaxConcurrency?: number;
  specialistTimeoutMs?: number;
  specialistMaxToolCalls?: number;
  shutdownGraceMs?: number;
  stdioShimCommand?: string;
  stdioShimArgs?: readonly string[];
  onEvent?: (event: WorkbenchEvent) => void;
  createRunner?: (options: AcpSessionRunnerOptions) => AcpSessionRunnerLike;
  now?: () => string;
}

export interface StartRunOptions {
  prompt: string;
  agentId?: string;
  mode?: ResearchMode;
  turnId?: string;
  skillId?: string;
  runTimeoutMs?: number;
  maxToolCalls?: number;
  extraEnv?: Record<string, string>;
}

export interface StartTurnOptions {
  prompt: string;
  mode?: ResearchMode;
  skillId?: string;
  agentId?: string;
  agentProfileId?: string;
  runTimeoutMs?: number;
  maxToolCalls?: number;
  extraEnv?: Record<string, string>;
}

export interface ResumeRunOptions {
  agentId?: string;
  prompt?: string;
  mode?: ResearchMode;
  turnId?: string;
  skillId?: string;
  runTimeoutMs?: number;
  maxToolCalls?: number;
  extraEnv?: Record<string, string>;
}

export interface RunResult {
  sessionId: string;
  runId: string;
  turnId: string;
  mode: ResearchMode;
  agentId: string;
  status: "COMPLETED" | "PAUSED_QUOTA" | "INTERRUPTED" | "FAILED";
  reportId?: string;
  bundle?: ReportBundle;
  errorCode?: NormalizedErrorCode;
  errorMessage?: string;
}

export interface RunHandle {
  sessionId: string;
  runId: string;
  turnId: string;
  mode: ResearchMode;
  agentId: string;
  turn: SessionTurn;
  done: Promise<RunResult>;
}

type AbortReason =
  | { kind: "cancelled"; message: string }
  | { kind: "timeout"; message: string }
  | { kind: "max_tool_calls"; message: string };

interface QueuedSpecialist {
  subRunId: string;
  agent: SpecialistRole;
  label: string;
  briefPreview: string;
  resolve: () => void;
  reject: (error: Error) => void;
}

interface ActiveSpecialist {
  subRunId: string;
  agent: SpecialistRole;
  label: string;
  briefPreview: string;
  runner: AcpSessionRunnerLike;
  timer: ReturnType<typeof setTimeout>;
  abortMessage?: string;
}

interface ActiveRun {
  sessionId: string;
  runId: string;
  turnId: string;
  mode: ResearchMode;
  agentId: string;
  profile: LocalAgentProfile;
  runner: AcpSessionRunnerLike;
  maxToolCalls: number;
  runTimeoutMs: number;
  startedAtMs: number;
  extraEnv?: Record<string, string>;
  timer: ReturnType<typeof setTimeout>;
  abortReason?: AbortReason;
  specialistMaxConcurrency: number;
  runningSpecialists: number;
  specialistQueue: QueuedSpecialist[];
  activeSpecialists: Map<string, ActiveSpecialist>;
}

interface SessionRunConfig {
  prompt: string;
  mode: ResearchMode;
  skillId?: string;
}

function getAbortReason(active: ActiveRun): AbortReason | undefined {
  return active.abortReason;
}

function getSpecialistAbortMessage(child: ActiveSpecialist): string | undefined {
  return child.abortMessage;
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;

  let bytes = 0;
  let endIndex = 0;
  for (const ch of text) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (bytes + chBytes > maxBytes) break;
    bytes += chBytes;
    endIndex += ch.length;
  }
  return text.slice(0, endIndex);
}

function sanitizeSingleLine(text: string, maxChars = 160): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, Math.max(0, maxChars - 3))}...`;
}

export function truncateSpecialistBrief(
  brief: string,
  maxChars = MAX_SPECIALIST_BRIEF_CHARS,
): string {
  return sanitizeSingleLine(brief, maxChars);
}

function extractCitedEvidenceIds(markdown: string): string[] {
  const seen = new Set<string>();
  for (const match of markdown.matchAll(EVIDENCE_ID_GLOBAL_RE)) {
    seen.add(match[0]);
  }
  return Array.from(seen);
}

/**
 * Builds a bounded UTF-8 manifest of prior evidence records (strictly <= `maxBytes`, default 4 KB)
 * for injection into resumed or follow-up turns.
 */
export function buildPriorEvidenceManifest(
  records: readonly EvidenceRecord[],
  maxBytes = MAX_PRIOR_EVIDENCE_MANIFEST_BYTES,
): string {
  if (records.length === 0 || maxBytes <= 0) {
    return "";
  }

  const lines = records.map((record) => {
    const summary = sanitizeSingleLine(record.summary);
    return `- [${record.evidenceId}] ${record.source} | ${record.asOf} | ${summary}`;
  });

  const fullText = lines.join("\n");
  if (Buffer.byteLength(fullText, "utf8") <= maxBytes) {
    return fullText;
  }

  const kept: string[] = [];
  let usedBytes = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    const remainingAfterThis = lines.length - (i + 1);
    const footer =
      remainingAfterThis > 0
        ? `\n... (omitted ${remainingAfterThis} evidence records; call list_evidence for full list)`
        : "";
    const prefix = kept.length > 0 ? "\n" : "";
    const candidateBytes =
      usedBytes + Buffer.byteLength(prefix + line, "utf8") + Buffer.byteLength(footer, "utf8");

    if (candidateBytes <= maxBytes) {
      kept.push(line);
      usedBytes += Buffer.byteLength(prefix + line, "utf8");
    } else {
      break;
    }
  }

  const omittedCount = lines.length - kept.length;
  const footerLine = `... (omitted ${omittedCount} evidence records; call list_evidence for full list)`;

  if (kept.length === 0) {
    return truncateUtf8(footerLine, maxBytes);
  }

  const result = `${kept.join("\n")}\n${footerLine}`;
  return Buffer.byteLength(result, "utf8") <= maxBytes ? result : truncateUtf8(result, maxBytes);
}

/**
 * Builds a bounded UTF-8 summary of completed prior turns (strictly <= `maxBytes`, default 2 KB)
 * so follow-up turns inherit prior questions, plans, and conclusions without unbounded prompt growth.
 */
export function buildPriorTurnsContext(
  turns: readonly SessionTurn[],
  maxBytes = MAX_PRIOR_TURNS_CONTEXT_BYTES,
): string {
  if (turns.length === 0 || maxBytes <= 0) {
    return "";
  }

  const completed = turns.filter((turn) => turn.status === "COMPLETED");
  if (completed.length === 0) {
    return "";
  }

  const blocks = completed.map((turn) => {
    const promptLine = sanitizeSingleLine(turn.prompt, 200);
    const answerExcerpt = turn.report
      ? sanitizeSingleLine(turn.report.markdown, 320)
      : "(no report snapshot)";
    return [
      `### Turn ${turn.turnIndex} (${turn.mode})`,
      `- User: ${promptLine}`,
      `- Summary: ${answerExcerpt}`,
    ].join("\n");
  });

  const fullText = blocks.join("\n\n");
  if (Buffer.byteLength(fullText, "utf8") <= maxBytes) {
    return fullText;
  }

  // Keep the most recent turns that fit within the byte budget.
  const keptReversed: string[] = [];
  let usedBytes = 0;

  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i] as string;
    const omittedBefore = i;
    const header = omittedBefore > 0 ? `... (omitted ${omittedBefore} earlier turns)\n\n` : "";
    const separator = keptReversed.length > 0 ? "\n\n" : "";
    const candidateBytes =
      usedBytes + Buffer.byteLength(separator + block, "utf8") + Buffer.byteLength(header, "utf8");

    if (candidateBytes <= maxBytes) {
      keptReversed.push(block);
      usedBytes += Buffer.byteLength(separator + block, "utf8");
    } else {
      break;
    }
  }

  const omittedCount = blocks.length - keptReversed.length;
  if (keptReversed.length === 0) {
    const latest = blocks[blocks.length - 1] as string;
    return truncateUtf8(latest, maxBytes);
  }

  const kept = keptReversed.reverse();
  const prefix = omittedCount > 0 ? `... (omitted ${omittedCount} earlier turns)\n\n` : "";
  const result = `${prefix}${kept.join("\n\n")}`;
  return Buffer.byteLength(result, "utf8") <= maxBytes ? result : truncateUtf8(result, maxBytes);
}

function userFacingFailureCopy(
  errorCode: NormalizedErrorCode,
  abortReason?: AbortReason,
): { message: string; guidance: string } {
  if (abortReason?.kind === "timeout") {
    return {
      message: abortReason.message,
      guidance:
        "单次研究已超过运行时间上限，已收集的证据已保存，可点击继续研究或切换其他 AI 引擎。",
    };
  }
  if (abortReason?.kind === "max_tool_calls") {
    return {
      message: abortReason.message,
      guidance: "本次研究已达到单轮工具调用上限，已收集的证据已保存，可点击继续研究完成报告撰写。",
    };
  }
  switch (errorCode) {
    case "ENGINE_QUOTA_OR_AUTH":
      return {
        message: "当前 AI 引擎已达到配额上限或登录态失效，已收集的证据已完整保存。",
        guidance: "请切换其他可用 AI 引擎后点击继续研究，或重新登录当前引擎后重试。",
      };
    case "DATA_SOURCE_ERROR":
      return {
        message: "数据源访问失败，未能完成本次研究。",
        guidance: "请检查网络连接或数据源设置后重试。",
      };
    case "LOCAL_RUNTIME_ERROR":
      return {
        message: "本地运行环境发生异常，未能完成本次研究。",
        guidance: "请稍后重试，或切换其他 AI 引擎继续研究。",
      };
  }
}

export class RunManager {
  private readonly repository: AnchorRepository;
  private readonly mcpServer: AnchorMcpHttpServer;
  private readonly options: RunManagerOptions;
  private readonly defaultSkillId: string | undefined;
  private readonly defaultRunTimeoutMs: number;
  private readonly defaultMaxToolCalls: number;
  private readonly specialistMaxConcurrency: number;
  private readonly specialistTimeoutMs: number;
  private readonly specialistMaxToolCalls: number;
  private readonly shutdownGraceMs: number;
  private readonly now: () => string;

  private readonly activeRuns = new Map<string, ActiveRun>();
  private readonly activeRunsByRunId = new Map<string, ActiveRun>();
  private readonly sessionConfigs = new Map<string, SessionRunConfig>();

  constructor(options: RunManagerOptions) {
    this.options = options;
    this.repository = options.repository;
    this.mcpServer = options.mcpServer;
    this.defaultSkillId = options.defaultSkillId;
    this.defaultRunTimeoutMs = options.runTimeoutMs ?? DEFAULT_RUN_TIMEOUT_MS;
    this.defaultMaxToolCalls = options.maxToolCalls ?? DEFAULT_MAX_TOOL_CALLS;
    this.specialistMaxConcurrency = Math.max(
      1,
      options.specialistMaxConcurrency ?? DEFAULT_SPECIALIST_MAX_CONCURRENCY,
    );
    this.specialistTimeoutMs = options.specialistTimeoutMs ?? DEFAULT_SPECIALIST_TIMEOUT_MS;
    this.specialistMaxToolCalls =
      options.specialistMaxToolCalls ?? DEFAULT_SPECIALIST_MAX_TOOL_CALLS;
    this.shutdownGraceMs = options.shutdownGraceMs ?? DEFAULT_SHUTDOWN_GRACE_MS;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  isRunning(sessionId: string): boolean {
    return this.activeRuns.has(sessionId);
  }

  getActiveRunCount(): number {
    return this.activeRuns.size;
  }

  /** Hook for `AnchorMcpHttpServerOptions.onEvidenceRecorded`. */
  handleEvidenceRecorded(record: EvidenceRecord): void {
    const activeTurnId = this.activeRuns.get(record.sessionId)?.turnId;
    this.emitEvent({
      type: "evidence.recorded",
      sessionId: record.sessionId,
      ...(activeTurnId !== undefined ? { turnId: activeTurnId } : {}),
      evidenceId: record.evidenceId,
      kind: record.kind,
      source: record.source,
      title: record.title,
      asOf: record.asOf,
      summary: record.summary,
      ...(record.url !== undefined ? { url: record.url } : {}),
    });
  }

  /** Hook for `AnchorMcpHttpServerOptions.onToolCalled`. */
  handleToolCalled(event: McpToolCalledEvent): void {
    const active = this.activeRuns.get(event.sessionId);
    const turnId = event.turnId ?? active?.turnId;

    this.emitEvent({
      type: "tool.called",
      sessionId: event.sessionId,
      ...(turnId !== undefined ? { turnId } : {}),
      toolName: event.toolName,
      source: "anchor-data",
      status: event.status,
      ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
      ...(event.evidenceId !== undefined ? { evidenceId: event.evidenceId } : {}),
    });

    if (
      active !== undefined &&
      event.status === "failed" &&
      event.error?.includes("Tool call limit exceeded")
    ) {
      if (active.runId === event.runId) {
        this.abortActiveRun(active, {
          kind: "max_tool_calls",
          message: `单轮工具调用次数已达到上限（${active.maxToolCalls} 次），已终止本次运行。`,
        });
      } else {
        const child = active.activeSpecialists.get(event.runId);
        if (child !== undefined && child.abortMessage === undefined) {
          child.abortMessage = `子专家工具调用次数已达到上限（${this.specialistMaxToolCalls} 次）。`;
          clearTimeout(child.timer);
          void child.runner.terminate();
        }
      }
    }
  }

  /** Hook for `AnchorMcpHttpServerOptions.onDataSourceError`. */
  handleDataSourceError(_event: McpDataSourceErrorEvent): void {
    // DataSourceError already persisted a data_gap EvidenceRecord (emitted via handleEvidenceRecorded)
    // and recorded a failed tool.called event; research continues so the report can disclose the gap.
  }

  /**
   * Starts a research run for a session (Phase 1 compatible).
   * Automatically creates or binds a `session_turns` record when `turnId` is omitted.
   */
  startRun(sessionId: string, options: StartRunOptions): RunHandle {
    const session = this.repository.getSession(sessionId);
    if (session === null) {
      throw new Error(`Session "${sessionId}" not found`);
    }

    const mode: ResearchMode = options.mode ?? "auto";
    const agentId = options.agentId ?? session.preferredAgent;
    const skillId = options.skillId ?? this.defaultSkillId;

    return this.launchTurn({
      sessionId,
      sessionTitle: session.title,
      ticker: session.ticker ?? undefined,
      agentId,
      mode,
      prompt: options.prompt,
      ...(options.turnId !== undefined ? { turnId: options.turnId } : {}),
      ...(skillId !== undefined ? { skillId } : {}),
      runTimeoutMs: options.runTimeoutMs ?? this.defaultRunTimeoutMs,
      maxToolCalls: options.maxToolCalls ?? this.defaultMaxToolCalls,
      ...(options.extraEnv !== undefined ? { extraEnv: options.extraEnv } : {}),
    });
  }

  /**
   * Starts a new conversational turn in an existing research session.
   * Rejects concurrent main turns on the same session before persisting a turn record.
   */
  startTurn(sessionId: string, input: StartTurnOptions): RunHandle {
    const session = this.repository.getSession(sessionId);
    if (session === null) {
      throw new Error(`Session "${sessionId}" not found`);
    }

    const mode: ResearchMode = input.mode ?? "auto";
    const agentId = input.agentId ?? input.agentProfileId ?? session.preferredAgent;
    const skillId = input.skillId ?? this.defaultSkillId;

    return this.launchTurn({
      sessionId,
      sessionTitle: session.title,
      ticker: session.ticker ?? undefined,
      agentId,
      mode,
      prompt: input.prompt,
      ...(skillId !== undefined ? { skillId } : {}),
      runTimeoutMs: input.runTimeoutMs ?? this.defaultRunTimeoutMs,
      maxToolCalls: input.maxToolCalls ?? this.defaultMaxToolCalls,
      ...(input.extraEnv !== undefined ? { extraEnv: input.extraEnv } : {}),
    });
  }

  resumeRun(sessionId: string, options: ResumeRunOptions = {}): RunHandle {
    const session = this.repository.getSession(sessionId);
    if (session === null) {
      throw new Error(`Session "${sessionId}" not found`);
    }

    const savedConfig = this.sessionConfigs.get(sessionId);
    const latestTurn = this.repository.getLatestTurn(sessionId);
    const agentId = options.agentId ?? session.preferredAgent;
    const prompt = options.prompt ?? savedConfig?.prompt ?? latestTurn?.prompt ?? session.title;
    const mode: ResearchMode = options.mode ?? savedConfig?.mode ?? latestTurn?.mode ?? "auto";
    const skillId =
      options.skillId ?? savedConfig?.skillId ?? latestTurn?.skillId ?? this.defaultSkillId;

    const resumeTurnId =
      options.turnId ??
      (latestTurn !== null && latestTurn.status !== "COMPLETED" ? latestTurn.id : undefined);

    return this.launchTurn({
      sessionId,
      sessionTitle: session.title,
      ticker: session.ticker ?? undefined,
      agentId,
      mode,
      prompt,
      ...(resumeTurnId !== undefined ? { turnId: resumeTurnId } : {}),
      ...(skillId !== undefined ? { skillId } : {}),
      runTimeoutMs: options.runTimeoutMs ?? this.defaultRunTimeoutMs,
      maxToolCalls: options.maxToolCalls ?? this.defaultMaxToolCalls,
      ...(options.extraEnv !== undefined ? { extraEnv: options.extraEnv } : {}),
    });
  }

  /**
   * Executes a delegated specialist sub-task via an isolated child `AcpSessionRunner`.
   * Bound to `AnchorMcpHttpServer.setOnRunAgent(...)` for the `run_agent` MCP tool.
   */
  async runSpecialist(request: RunAgentRequest): Promise<RunAgentResult> {
    const parent = this.activeRunsByRunId.get(request.runId);
    if (
      parent === undefined ||
      parent.sessionId !== request.sessionId ||
      parent.abortReason !== undefined
    ) {
      throw new Error("Parent research run is no longer active or has been cancelled");
    }

    if (parent.mode === "plan") {
      throw new Error("Specialist delegation is disabled in Plan mode");
    }

    const specialist = getSpecialist(request.agent);
    const briefPreview = truncateSpecialistBrief(request.brief, MAX_SPECIALIST_BRIEF_CHARS);

    const subRunId = this.mcpServer.registerRun(parent.sessionId, {
      allowDelegation: false,
      maxToolCalls: this.specialistMaxToolCalls,
      turnId: parent.turnId,
    });

    // Acquire concurrency slot (default max 2 per parent run).
    let slotAcquired = false;
    if (parent.runningSpecialists >= parent.specialistMaxConcurrency) {
      this.emitEvent({
        type: "specialist.status",
        sessionId: parent.sessionId,
        turnId: parent.turnId,
        subRunId,
        agent: specialist.name,
        label: specialist.label,
        brief: briefPreview,
        status: "queued",
      });

      try {
        await new Promise<void>((resolve, reject) => {
          parent.specialistQueue.push({
            subRunId,
            agent: specialist.name,
            label: specialist.label,
            briefPreview,
            resolve,
            reject,
          });
        });
        slotAcquired = true;
      } catch (error) {
        // Already marked failed & unregistered by terminateAllSpecialists.
        this.mcpServer.unregisterRun(subRunId);
        throw error;
      }
    } else {
      parent.runningSpecialists += 1;
      slotAcquired = true;
    }

    const startMs = Date.now();
    let childRunner: AcpSessionRunnerLike | undefined;
    let specialistTimer: ReturnType<typeof setTimeout> | undefined;
    let activeSpecialist: ActiveSpecialist | undefined;

    try {
      const parentAbortBeforeStart = getAbortReason(parent);
      if (parentAbortBeforeStart !== undefined) {
        throw new Error(parentAbortBeforeStart.message);
      }

      this.emitEvent({
        type: "specialist.status",
        sessionId: parent.sessionId,
        turnId: parent.turnId,
        subRunId,
        agent: specialist.name,
        label: specialist.label,
        brief: briefPreview,
        status: "running",
      });

      const attachedEvidence: AttachedEvidenceItem[] = [];
      for (const evId of request.evidenceIds) {
        const record = this.repository.getEvidence(parent.sessionId, evId);
        if (record !== null) {
          attachedEvidence.push({
            evidenceId: record.evidenceId,
            kind: record.kind,
            source: record.source,
            title: record.title,
            asOf: record.asOf,
            summary: record.summary,
          });
        }
      }

      const specialistPrompt = buildSpecialistPrompt({
        specialist,
        brief: request.brief,
        ...(attachedEvidence.length > 0 ? { attachedEvidence } : {}),
      });

      const elapsedParentMs = Date.now() - parent.startedAtMs;
      const remainingParentMs = Math.max(1_000, parent.runTimeoutMs - elapsedParentMs);
      const timeoutMs = Math.min(this.specialistTimeoutMs, remainingParentMs);

      const childEnv: Record<string, string> = {
        ...(parent.extraEnv ?? {}),
        ANCHOR_SPECIALIST_ROLE: specialist.name,
        ANCHOR_SUB_RUN_ID: subRunId,
      };

      const runnerOptions: AcpSessionRunnerOptions = {
        command: parent.profile.command,
        args: parent.profile.args,
        mcpTransport: parent.profile.mcpTransport,
        mcpUrl: this.mcpServer.getEndpointUrl(subRunId),
        shutdownGraceMs: this.shutdownGraceMs,
        ...(this.options.stdioShimCommand !== undefined
          ? { stdioShimCommand: this.options.stdioShimCommand }
          : {}),
        ...(this.options.stdioShimArgs !== undefined
          ? { stdioShimArgs: this.options.stdioShimArgs }
          : {}),
        extraEnv: childEnv,
        callbacks: {
          onToolDenied: (denied) => {
            this.emitEvent({
              type: "tool.denied",
              sessionId: parent.sessionId,
              turnId: parent.turnId,
              toolName: denied.toolName,
              reason: denied.reason,
              ...(denied.serverName !== undefined ? { serverName: denied.serverName } : {}),
            });
          },
        },
      };

      childRunner = this.options.createRunner
        ? this.options.createRunner(runnerOptions)
        : new AcpSessionRunner(runnerOptions);

      const currentRunner = childRunner;
      specialistTimer = setTimeout(() => {
        if (activeSpecialist !== undefined && activeSpecialist.abortMessage === undefined) {
          activeSpecialist.abortMessage = `子专家「${specialist.label}」运行超时（已超过 ${Math.round(timeoutMs / 1000)} 秒上限）。`;
          void currentRunner.terminate();
        }
      }, timeoutMs);

      activeSpecialist = {
        subRunId,
        agent: specialist.name,
        label: specialist.label,
        briefPreview,
        runner: currentRunner,
        timer: specialistTimer,
      };
      parent.activeSpecialists.set(subRunId, activeSpecialist);

      const childResult = await currentRunner.run(specialistPrompt);

      const specialistAbort = getSpecialistAbortMessage(activeSpecialist);
      if (specialistAbort !== undefined) {
        throw new Error(specialistAbort);
      }
      const parentAbortAfterRun = getAbortReason(parent);
      if (parentAbortAfterRun !== undefined) {
        throw new Error(parentAbortAfterRun.message);
      }

      const durationMs = Math.max(0, Date.now() - startMs);
      const citedEvidenceIds = extractCitedEvidenceIds(childResult.finalMessage);
      const summary =
        sanitizeSingleLine(childResult.finalMessage, MAX_SPECIALIST_BRIEF_CHARS) ||
        `${specialist.label} 专项分析报告`;

      const record = this.repository.recordEvidence({
        sessionId: parent.sessionId,
        kind: "agent_report",
        source: `specialist:${specialist.name}`,
        title: `${specialist.label} 专项报告`,
        asOf: this.now(),
        summary,
        rawPayload: {
          agent: specialist.name,
          label: specialist.label,
          brief: request.brief,
          inputEvidenceIds: request.evidenceIds,
          markdown: childResult.finalMessage,
          citedEvidenceIds,
          durationMs,
        },
        createdAt: this.now(),
      });

      this.handleEvidenceRecorded(record);

      this.emitEvent({
        type: "specialist.status",
        sessionId: parent.sessionId,
        turnId: parent.turnId,
        subRunId,
        agent: specialist.name,
        label: specialist.label,
        brief: briefPreview,
        status: "completed",
        evidenceId: record.evidenceId,
        durationMs,
      });

      return {
        evidenceId: record.evidenceId,
        agent: specialist.name,
        label: specialist.label,
        report: childResult.finalMessage,
        summary,
        durationMs,
      };
    } catch (error) {
      const durationMs = Math.max(0, Date.now() - startMs);
      const errorMessage =
        activeSpecialist?.abortMessage ?? (error instanceof Error ? error.message : String(error));

      this.emitEvent({
        type: "specialist.status",
        sessionId: parent.sessionId,
        turnId: parent.turnId,
        subRunId,
        agent: specialist.name,
        label: specialist.label,
        brief: briefPreview,
        status: "failed",
        durationMs,
        error: errorMessage,
      });

      throw new Error(errorMessage);
    } finally {
      if (specialistTimer !== undefined) {
        clearTimeout(specialistTimer);
      }
      parent.activeSpecialists.delete(subRunId);
      this.mcpServer.unregisterRun(subRunId);

      if (childRunner !== undefined) {
        await childRunner.terminate();
      }

      if (slotAcquired) {
        const next =
          getAbortReason(parent) === undefined ? parent.specialistQueue.shift() : undefined;
        if (next !== undefined) {
          next.resolve();
        } else {
          parent.runningSpecialists = Math.max(0, parent.runningSpecialists - 1);
        }
      }
    }
  }

  async cancelRun(sessionId: string): Promise<boolean> {
    const active = this.activeRuns.get(sessionId);
    if (active === undefined) {
      return false;
    }

    if (active.abortReason === undefined) {
      active.abortReason = {
        kind: "cancelled",
        message: "研究任务已被用户取消",
      };
    }

    clearTimeout(active.timer);
    await Promise.allSettled([
      this.terminateAllSpecialists(active, active.abortReason.message),
      active.runner.terminate(),
    ]);
    return true;
  }

  async shutdown(): Promise<void> {
    const sessionIds = Array.from(this.activeRuns.keys());
    await Promise.allSettled(sessionIds.map((id) => this.cancelRun(id)));
  }

  private resolveProfiles(): readonly LocalAgentProfile[] {
    if (this.options.agentProfiles !== undefined) {
      return this.options.agentProfiles;
    }
    return loadAgentProfiles(
      this.options.agentsConfigPath !== undefined
        ? { configPath: this.options.agentsConfigPath }
        : undefined,
    );
  }

  private emitEvent(input: AppendEventInput): WorkbenchEvent {
    const persisted = this.repository.appendEvent(input);
    this.options.onEvent?.(persisted);
    return persisted;
  }

  private async terminateAllSpecialists(active: ActiveRun, reasonMessage: string): Promise<void> {
    const queued = active.specialistQueue.splice(0, active.specialistQueue.length);
    for (const waiter of queued) {
      this.mcpServer.unregisterRun(waiter.subRunId);
      this.emitEvent({
        type: "specialist.status",
        sessionId: active.sessionId,
        turnId: active.turnId,
        subRunId: waiter.subRunId,
        agent: waiter.agent,
        label: waiter.label,
        brief: waiter.briefPreview,
        status: "failed",
        error: reasonMessage,
      });
      waiter.reject(new Error(reasonMessage));
    }

    const running = Array.from(active.activeSpecialists.values());
    for (const child of running) {
      if (child.abortMessage === undefined) {
        child.abortMessage = reasonMessage;
      }
      clearTimeout(child.timer);
      this.mcpServer.unregisterRun(child.subRunId);
    }

    await Promise.allSettled(running.map((child) => child.runner.terminate()));
  }

  private abortActiveRun(active: ActiveRun, reason: AbortReason): void {
    if (active.abortReason !== undefined) {
      return;
    }
    active.abortReason = reason;
    clearTimeout(active.timer);
    void this.terminateAllSpecialists(active, reason.message);
    void active.runner.terminate();
  }

  private launchTurn(params: {
    sessionId: string;
    sessionTitle: string;
    ticker?: string | undefined;
    agentId: string;
    mode: ResearchMode;
    prompt: string;
    turnId?: string;
    skillId?: string;
    runTimeoutMs: number;
    maxToolCalls: number;
    extraEnv?: Record<string, string>;
  }): RunHandle {
    if (this.activeRuns.has(params.sessionId)) {
      throw new Error(`Session "${params.sessionId}" already has an active run`);
    }

    const profiles = this.resolveProfiles();
    const profile = profiles.find((item) => item.id === params.agentId);
    if (profile === undefined) {
      throw new Error(`Unknown AI engine profile "${params.agentId}"`);
    }

    let selectedSkill: MainPromptSkill | undefined;
    let resolvedSkillId: string | undefined;
    if (params.skillId !== undefined && params.skillId.trim().length > 0) {
      const loaded = loadCatalogSkill(params.skillId, this.options.skillsDir);
      resolvedSkillId = loaded.id;
      selectedSkill = {
        id: loaded.id,
        name: loaded.name,
        description: loaded.description,
        body: loaded.body,
      };
    }

    let turn: SessionTurn;
    if (params.turnId !== undefined) {
      const existing = this.repository.getTurn(params.turnId);
      if (existing !== null && existing.sessionId === params.sessionId) {
        const updated = this.repository.updateTurnStatus(existing.id, "RUNNING", {
          completedAt: null,
        });
        turn = updated ?? { ...existing, status: "RUNNING", completedAt: null };
      } else {
        turn = this.repository.createTurn({
          id: params.turnId,
          sessionId: params.sessionId,
          prompt: params.prompt,
          mode: params.mode,
          agentId: params.agentId,
          skillId: resolvedSkillId ?? null,
          status: "RUNNING",
          createdAt: this.now(),
        });
      }
    } else {
      turn = this.repository.createTurn({
        sessionId: params.sessionId,
        prompt: params.prompt,
        mode: params.mode,
        agentId: params.agentId,
        skillId: resolvedSkillId ?? null,
        status: "RUNNING",
        createdAt: this.now(),
      });
    }

    this.sessionConfigs.set(params.sessionId, {
      prompt: params.prompt,
      mode: params.mode,
      ...(resolvedSkillId !== undefined ? { skillId: resolvedSkillId } : {}),
    });

    const priorTurns = this.repository
      .listTurns(params.sessionId)
      .filter((item) => item.id !== turn.id && item.status === "COMPLETED");
    const priorTurnsContext = buildPriorTurnsContext(priorTurns, MAX_PRIOR_TURNS_CONTEXT_BYTES);

    const priorRecords = this.repository.listEvidence(params.sessionId);
    const priorEvidenceManifest = buildPriorEvidenceManifest(
      priorRecords,
      MAX_PRIOR_EVIDENCE_MANIFEST_BYTES,
    );

    const systemPrompt = buildMainSystemPrompt({
      mode: params.mode,
      ...(selectedSkill !== undefined ? { skill: selectedSkill } : {}),
      availableSkills: listSkillSummaries(this.options.skillsDir),
      specialists: SPECIALISTS,
      ...(priorTurnsContext.length > 0 ? { priorTurnsContext } : {}),
      ...(priorEvidenceManifest.length > 0 ? { priorEvidenceManifest } : {}),
    });

    const tickerLine =
      params.ticker !== undefined && params.ticker.trim().length > 0
        ? `\n- **Target Ticker**: ${params.ticker.trim()}`
        : "";
    const renderedPrompt = `${systemPrompt}\n\n## User Request\n${params.prompt.trim()}${tickerLine}`;

    const runId = this.mcpServer.registerRun(params.sessionId, {
      maxToolCalls: params.maxToolCalls,
      allowDelegation: params.mode !== "plan",
      turnId: turn.id,
    });
    const mcpUrl = this.mcpServer.getEndpointUrl(runId);

    const runnerOptions: AcpSessionRunnerOptions = {
      command: profile.command,
      args: profile.args,
      mcpTransport: profile.mcpTransport,
      mcpUrl,
      shutdownGraceMs: this.shutdownGraceMs,
      ...(this.options.stdioShimCommand !== undefined
        ? { stdioShimCommand: this.options.stdioShimCommand }
        : {}),
      ...(this.options.stdioShimArgs !== undefined
        ? { stdioShimArgs: this.options.stdioShimArgs }
        : {}),
      ...(params.extraEnv !== undefined ? { extraEnv: params.extraEnv } : {}),
      callbacks: {
        onAgentDelta: (delta) => {
          this.emitEvent({
            type: "agent.delta",
            sessionId: params.sessionId,
            turnId: turn.id,
            stream: delta.stream,
            text: delta.text,
          });
        },
        onToolDenied: (denied) => {
          this.emitEvent({
            type: "tool.denied",
            sessionId: params.sessionId,
            turnId: turn.id,
            toolName: denied.toolName,
            reason: denied.reason,
            ...(denied.serverName !== undefined ? { serverName: denied.serverName } : {}),
          });
        },
      },
    };

    const runner = this.options.createRunner
      ? this.options.createRunner(runnerOptions)
      : new AcpSessionRunner(runnerOptions);

    this.repository.updateSessionStatus(params.sessionId, "RUNNING", {
      preferredAgent: params.agentId,
    });
    this.emitEvent({
      type: "session.state",
      sessionId: params.sessionId,
      turnId: turn.id,
      status: "RUNNING",
      agentId: params.agentId,
    });

    const active: ActiveRun = {
      sessionId: params.sessionId,
      runId,
      turnId: turn.id,
      mode: params.mode,
      agentId: params.agentId,
      profile,
      runner,
      maxToolCalls: params.maxToolCalls,
      runTimeoutMs: params.runTimeoutMs,
      startedAtMs: Date.now(),
      ...(params.extraEnv !== undefined ? { extraEnv: params.extraEnv } : {}),
      timer: setTimeout(() => {
        this.abortActiveRun(active, {
          kind: "timeout",
          message: `研究任务运行超时（已超过 ${Math.round(params.runTimeoutMs / 1000)} 秒上限）。`,
        });
      }, params.runTimeoutMs),
      specialistMaxConcurrency: this.specialistMaxConcurrency,
      runningSpecialists: 0,
      specialistQueue: [],
      activeSpecialists: new Map<string, ActiveSpecialist>(),
    };

    this.activeRuns.set(params.sessionId, active);
    this.activeRunsByRunId.set(runId, active);

    const done = this.executeRun(active, renderedPrompt, params.sessionTitle, profiles);

    return {
      sessionId: params.sessionId,
      runId,
      turnId: turn.id,
      mode: params.mode,
      agentId: params.agentId,
      turn,
      done,
    };
  }

  private async executeRun(
    active: ActiveRun,
    renderedPrompt: string,
    sessionTitle: string,
    profiles: readonly LocalAgentProfile[],
  ): Promise<RunResult> {
    try {
      const result = await active.runner.run(renderedPrompt);

      if (active.abortReason !== undefined) {
        return this.finalizeAbortedRun(active, active.abortReason);
      }

      const frozenEvidence = this.repository.listEvidence(active.sessionId);
      const auditResult = citationsOf(result.finalMessage, frozenEvidence);
      const bundle: ReportBundle = {
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        sessionId: active.sessionId,
        title: sessionTitle,
        markdown: result.finalMessage,
        frozenEvidence,
        audit: {
          validCitations: auditResult.validCitations,
          missingCitations: auditResult.missingCitations,
          unusedEvidenceIds: auditResult.unusedEvidenceIds,
        },
        generatedAt: this.now(),
      };

      const snapshot = this.repository.saveReportSnapshot(active.sessionId, bundle);
      this.repository.updateTurnStatus(active.turnId, "COMPLETED", {
        reportSnapshotId: snapshot.id,
        completedAt: this.now(),
      });
      this.repository.updateSessionStatus(active.sessionId, "COMPLETED");
      this.emitEvent({
        type: "session.state",
        sessionId: active.sessionId,
        turnId: active.turnId,
        status: "COMPLETED",
        agentId: active.agentId,
      });
      this.emitEvent({
        type: "run.completed",
        sessionId: active.sessionId,
        turnId: active.turnId,
        reportId: snapshot.id,
        bundle: snapshot.bundle,
        evidenceCount: frozenEvidence.length,
      });

      return {
        sessionId: active.sessionId,
        runId: active.runId,
        turnId: active.turnId,
        mode: active.mode,
        agentId: active.agentId,
        status: "COMPLETED",
        reportId: snapshot.id,
        bundle: snapshot.bundle,
      };
    } catch (error) {
      if (active.abortReason !== undefined) {
        return this.finalizeAbortedRun(active, active.abortReason);
      }

      const rawErrorText =
        error instanceof AcpRunnerError
          ? `${error.message}\n${error.stderr}`.trim()
          : error instanceof Error
            ? error.message
            : String(error);

      const errorCode = classifyAgentError(active.agentId, rawErrorText, { profiles });
      const nextStatus = errorCode === "ENGINE_QUOTA_OR_AUTH" ? "PAUSED_QUOTA" : "FAILED";
      const copy = userFacingFailureCopy(errorCode);

      this.repository.updateTurnStatus(active.turnId, nextStatus, {
        completedAt: this.now(),
      });
      this.repository.updateSessionStatus(active.sessionId, nextStatus);
      this.emitEvent({
        type: "session.state",
        sessionId: active.sessionId,
        turnId: active.turnId,
        status: nextStatus,
        agentId: active.agentId,
        reason: copy.message,
      });
      this.emitEvent({
        type: "run.failed",
        sessionId: active.sessionId,
        turnId: active.turnId,
        errorCode,
        message: copy.message,
        guidance: copy.guidance,
        recoverable: true,
      });

      return {
        sessionId: active.sessionId,
        runId: active.runId,
        turnId: active.turnId,
        mode: active.mode,
        agentId: active.agentId,
        status: nextStatus,
        errorCode,
        errorMessage: copy.message,
      };
    } finally {
      clearTimeout(active.timer);
      await this.terminateAllSpecialists(
        active,
        active.abortReason?.message ?? "主研究任务已结束，子专家任务已终止",
      );
      this.mcpServer.unregisterRun(active.runId);
      this.activeRunsByRunId.delete(active.runId);
      if (this.activeRuns.get(active.sessionId) === active) {
        this.activeRuns.delete(active.sessionId);
      }
      await active.runner.terminate();
    }
  }

  private finalizeAbortedRun(active: ActiveRun, reason: AbortReason): RunResult {
    if (reason.kind === "cancelled") {
      this.repository.updateTurnStatus(active.turnId, "INTERRUPTED", {
        completedAt: this.now(),
      });
      this.repository.updateSessionStatus(active.sessionId, "INTERRUPTED");
      this.emitEvent({
        type: "session.state",
        sessionId: active.sessionId,
        turnId: active.turnId,
        status: "INTERRUPTED",
        agentId: active.agentId,
        reason: reason.message,
      });
      return {
        sessionId: active.sessionId,
        runId: active.runId,
        turnId: active.turnId,
        mode: active.mode,
        agentId: active.agentId,
        status: "INTERRUPTED",
        errorMessage: reason.message,
      };
    }

    const errorCode: NormalizedErrorCode = "LOCAL_RUNTIME_ERROR";
    const copy = userFacingFailureCopy(errorCode, reason);
    this.repository.updateTurnStatus(active.turnId, "FAILED", {
      completedAt: this.now(),
    });
    this.repository.updateSessionStatus(active.sessionId, "FAILED");
    this.emitEvent({
      type: "session.state",
      sessionId: active.sessionId,
      turnId: active.turnId,
      status: "FAILED",
      agentId: active.agentId,
      reason: copy.message,
    });
    this.emitEvent({
      type: "run.failed",
      sessionId: active.sessionId,
      turnId: active.turnId,
      errorCode,
      message: copy.message,
      guidance: copy.guidance,
      recoverable: true,
    });
    return {
      sessionId: active.sessionId,
      runId: active.runId,
      turnId: active.turnId,
      mode: active.mode,
      agentId: active.agentId,
      status: "FAILED",
      errorCode,
      errorMessage: copy.message,
    };
  }
}

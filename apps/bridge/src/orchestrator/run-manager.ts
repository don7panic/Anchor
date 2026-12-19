import {
  type EvidenceRecord,
  type NormalizedErrorCode,
  type ReportBundle,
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
import type { AnchorRepository, AppendEventInput } from "../db/repository.js";
import type {
  AnchorMcpHttpServer,
  McpDataSourceErrorEvent,
  McpToolCalledEvent,
} from "../mcp/server.js";
import { renderSkillPrompt } from "../skills/loader.js";

export const DEFAULT_RUN_TIMEOUT_MS = 10 * 60 * 1000;
export const DEFAULT_MAX_TOOL_CALLS = 30;
export const MAX_PRIOR_EVIDENCE_MANIFEST_BYTES = 4096;
export const DEFAULT_SKILL_ID = "equity-full-analysis";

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
  skillId?: string;
  runTimeoutMs?: number;
  maxToolCalls?: number;
  extraEnv?: Record<string, string>;
}

export interface ResumeRunOptions {
  agentId?: string;
  prompt?: string;
  skillId?: string;
  runTimeoutMs?: number;
  maxToolCalls?: number;
  extraEnv?: Record<string, string>;
}

export interface RunResult {
  sessionId: string;
  runId: string;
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
  agentId: string;
  done: Promise<RunResult>;
}

type AbortReason =
  | { kind: "cancelled"; message: string }
  | { kind: "timeout"; message: string }
  | { kind: "max_tool_calls"; message: string };

interface ActiveRun {
  sessionId: string;
  runId: string;
  agentId: string;
  runner: AcpSessionRunnerLike;
  maxToolCalls: number;
  timer: ReturnType<typeof setTimeout>;
  abortReason?: AbortReason;
}

interface SessionRunConfig {
  prompt: string;
  skillId: string;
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

/**
 * Builds a bounded UTF-8 manifest of prior evidence records (strictly <= `maxBytes`, default 4 KB)
 * for injection into a resumed session's Skill Prompt across engine switches.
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
  private readonly defaultSkillId: string;
  private readonly defaultRunTimeoutMs: number;
  private readonly defaultMaxToolCalls: number;
  private readonly shutdownGraceMs: number;
  private readonly now: () => string;

  private readonly activeRuns = new Map<string, ActiveRun>();
  private readonly sessionConfigs = new Map<string, SessionRunConfig>();

  constructor(options: RunManagerOptions) {
    this.options = options;
    this.repository = options.repository;
    this.mcpServer = options.mcpServer;
    this.defaultSkillId = options.defaultSkillId ?? DEFAULT_SKILL_ID;
    this.defaultRunTimeoutMs = options.runTimeoutMs ?? DEFAULT_RUN_TIMEOUT_MS;
    this.defaultMaxToolCalls = options.maxToolCalls ?? DEFAULT_MAX_TOOL_CALLS;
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
    this.emitEvent({
      type: "evidence.recorded",
      sessionId: record.sessionId,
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
    this.emitEvent({
      type: "tool.called",
      sessionId: event.sessionId,
      toolName: event.toolName,
      source: "anchor-data",
      status: event.status,
      ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
      ...(event.evidenceId !== undefined ? { evidenceId: event.evidenceId } : {}),
    });

    const active = this.activeRuns.get(event.sessionId);
    if (
      active !== undefined &&
      active.runId === event.runId &&
      event.status === "failed" &&
      event.error?.includes("Tool call limit exceeded")
    ) {
      this.abortActiveRun(active, {
        kind: "max_tool_calls",
        message: `单轮工具调用次数已达到上限（${active.maxToolCalls} 次），已终止本次运行。`,
      });
    }
  }

  /** Hook for `AnchorMcpHttpServerOptions.onDataSourceError`. */
  handleDataSourceError(_event: McpDataSourceErrorEvent): void {
    // DataSourceError already persisted a data_gap EvidenceRecord (emitted via handleEvidenceRecorded)
    // and recorded a failed tool.called event; research continues so the report can disclose the gap.
  }

  startRun(sessionId: string, options: StartRunOptions): RunHandle {
    const session = this.repository.getSession(sessionId);
    if (session === null) {
      throw new Error(`Session "${sessionId}" not found`);
    }

    const agentId = options.agentId ?? session.preferredAgent;
    const skillId = options.skillId ?? this.defaultSkillId;
    this.sessionConfigs.set(sessionId, { prompt: options.prompt, skillId });

    return this.launchRun({
      sessionId,
      sessionTitle: session.title,
      ticker: session.ticker ?? undefined,
      agentId,
      prompt: options.prompt,
      skillId,
      runTimeoutMs: options.runTimeoutMs ?? this.defaultRunTimeoutMs,
      maxToolCalls: options.maxToolCalls ?? this.defaultMaxToolCalls,
      ...(options.extraEnv !== undefined ? { extraEnv: options.extraEnv } : {}),
    });
  }

  resumeRun(sessionId: string, options: ResumeRunOptions = {}): RunHandle {
    const session = this.repository.getSession(sessionId);
    if (session === null) {
      throw new Error(`Session "${sessionId}" not found`);
    }

    const savedConfig = this.sessionConfigs.get(sessionId);
    const agentId = options.agentId ?? session.preferredAgent;
    const prompt = options.prompt ?? savedConfig?.prompt ?? session.title;
    const skillId = options.skillId ?? savedConfig?.skillId ?? this.defaultSkillId;
    this.sessionConfigs.set(sessionId, { prompt, skillId });

    const priorRecords = this.repository.listEvidence(sessionId);
    const priorEvidenceManifest = buildPriorEvidenceManifest(
      priorRecords,
      MAX_PRIOR_EVIDENCE_MANIFEST_BYTES,
    );

    return this.launchRun({
      sessionId,
      sessionTitle: session.title,
      ticker: session.ticker ?? undefined,
      agentId,
      prompt,
      skillId,
      priorEvidenceManifest,
      runTimeoutMs: options.runTimeoutMs ?? this.defaultRunTimeoutMs,
      maxToolCalls: options.maxToolCalls ?? this.defaultMaxToolCalls,
      ...(options.extraEnv !== undefined ? { extraEnv: options.extraEnv } : {}),
    });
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
    await active.runner.terminate();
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

  private abortActiveRun(active: ActiveRun, reason: AbortReason): void {
    if (active.abortReason !== undefined) {
      return;
    }
    active.abortReason = reason;
    clearTimeout(active.timer);
    void active.runner.terminate();
  }

  private launchRun(params: {
    sessionId: string;
    sessionTitle: string;
    ticker?: string | undefined;
    agentId: string;
    prompt: string;
    skillId: string;
    priorEvidenceManifest?: string;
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

    const renderedPrompt = renderSkillPrompt(
      params.skillId,
      {
        question: params.prompt,
        ...(params.ticker !== undefined ? { ticker: params.ticker } : {}),
        ...(params.priorEvidenceManifest !== undefined && params.priorEvidenceManifest.length > 0
          ? { priorEvidenceManifest: params.priorEvidenceManifest }
          : {}),
      },
      this.options.skillsDir,
    );

    const runId = this.mcpServer.registerRun(params.sessionId, {
      maxToolCalls: params.maxToolCalls,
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
            stream: delta.stream,
            text: delta.text,
          });
        },
        onToolDenied: (denied) => {
          this.emitEvent({
            type: "tool.denied",
            sessionId: params.sessionId,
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
      status: "RUNNING",
      agentId: params.agentId,
    });

    const active: ActiveRun = {
      sessionId: params.sessionId,
      runId,
      agentId: params.agentId,
      runner,
      maxToolCalls: params.maxToolCalls,
      timer: setTimeout(() => {
        this.abortActiveRun(active, {
          kind: "timeout",
          message: `研究任务运行超时（已超过 ${Math.round(params.runTimeoutMs / 1000)} 秒上限）。`,
        });
      }, params.runTimeoutMs),
    };

    this.activeRuns.set(params.sessionId, active);

    const done = this.executeRun(active, renderedPrompt, params.sessionTitle, profiles);

    return {
      sessionId: params.sessionId,
      runId,
      agentId: params.agentId,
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
      this.repository.updateSessionStatus(active.sessionId, "COMPLETED");
      this.emitEvent({
        type: "session.state",
        sessionId: active.sessionId,
        status: "COMPLETED",
        agentId: active.agentId,
      });
      this.emitEvent({
        type: "run.completed",
        sessionId: active.sessionId,
        reportId: snapshot.id,
        bundle: snapshot.bundle,
        evidenceCount: frozenEvidence.length,
      });

      return {
        sessionId: active.sessionId,
        runId: active.runId,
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

      this.repository.updateSessionStatus(active.sessionId, nextStatus);
      this.emitEvent({
        type: "session.state",
        sessionId: active.sessionId,
        status: nextStatus,
        agentId: active.agentId,
        reason: copy.message,
      });
      this.emitEvent({
        type: "run.failed",
        sessionId: active.sessionId,
        errorCode,
        message: copy.message,
        guidance: copy.guidance,
        recoverable: true,
      });

      return {
        sessionId: active.sessionId,
        runId: active.runId,
        agentId: active.agentId,
        status: nextStatus,
        errorCode,
        errorMessage: copy.message,
      };
    } finally {
      clearTimeout(active.timer);
      this.mcpServer.unregisterRun(active.runId);
      if (this.activeRuns.get(active.sessionId) === active) {
        this.activeRuns.delete(active.sessionId);
      }
      await active.runner.terminate();
    }
  }

  private finalizeAbortedRun(active: ActiveRun, reason: AbortReason): RunResult {
    if (reason.kind === "cancelled") {
      this.repository.updateSessionStatus(active.sessionId, "INTERRUPTED");
      this.emitEvent({
        type: "session.state",
        sessionId: active.sessionId,
        status: "INTERRUPTED",
        agentId: active.agentId,
        reason: reason.message,
      });
      return {
        sessionId: active.sessionId,
        runId: active.runId,
        agentId: active.agentId,
        status: "INTERRUPTED",
        errorMessage: reason.message,
      };
    }

    const errorCode: NormalizedErrorCode = "LOCAL_RUNTIME_ERROR";
    const copy = userFacingFailureCopy(errorCode, reason);
    this.repository.updateSessionStatus(active.sessionId, "FAILED");
    this.emitEvent({
      type: "session.state",
      sessionId: active.sessionId,
      status: "FAILED",
      agentId: active.agentId,
      reason: copy.message,
    });
    this.emitEvent({
      type: "run.failed",
      sessionId: active.sessionId,
      errorCode,
      message: copy.message,
      guidance: copy.guidance,
      recoverable: true,
    });
    return {
      sessionId: active.sessionId,
      runId: active.runId,
      agentId: active.agentId,
      status: "FAILED",
      errorCode,
      errorMessage: copy.message,
    };
  }
}

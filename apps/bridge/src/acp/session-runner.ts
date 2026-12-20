import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  type AnyMessage,
  type ClientConnection,
  type InitializeResponse,
  type McpServer,
  type NewSessionResponse,
  PROTOCOL_VERSION,
  type PromptResponse,
  type SessionConfigOption,
  type SessionNotification,
  type ToolCallStatus,
  client as createAcpClient,
  ndJsonStream,
} from "@agentclientprotocol/sdk";
import {
  type ModelCatalog,
  type ModelSelection,
  type SessionTurn,
  catalogSelectSchema,
} from "@anchor/shared";
import type { AgentMcpTransport } from "./agent-profiles.js";
import { type MessageChunk, extractFinalReport, extractResearchOverview } from "./final-report.js";
import {
  DEFAULT_ALLOWED_MCP_SERVER_NAME,
  PermissionGate,
  type ToolDeniedPayload,
} from "./permission-gate.js";

export const DEFAULT_SHUTDOWN_GRACE_MS = 5_000;
const MAX_STDERR_BYTES = 64 * 1024;

const SENSITIVE_ENV_PREFIXES = ["LONGPORT_", "LONGBRIDGE_", "ANCHOR_SEC_"] as const;
const SENSITIVE_ENV_KEYS = new Set<string>([
  "LONGPORT_APP_KEY",
  "LONGPORT_APP_SECRET",
  "LONGPORT_ACCESS_TOKEN",
  "ANCHOR_SEC_USER_AGENT",
]);

export interface AcpAgentDeltaEvent {
  stream: "thought" | "message";
  text: string;
}

export interface AcpToolCallUpdateEvent {
  callId: string;
  toolName?: string;
  status?: "started" | "succeeded" | "failed";
}

export interface AcpSessionRunnerCallbacks {
  onAgentDelta?: (event: AcpAgentDeltaEvent) => void;
  onToolDenied?: (event: ToolDeniedPayload) => void;
  onToolCallUpdate?: (event: AcpToolCallUpdateEvent) => void;
  onStderr?: (chunk: string) => void;
}

export interface AcpSessionRunnerOptions {
  selection?: ModelSelection;
  onConfigConfirmed?: (actual: NonNullable<SessionTurn["actualConfig"]>) => void;
  command: string;
  args: readonly string[];
  mcpTransport: AgentMcpTransport;
  /** Set only for the resolved project-owned Codex ACP adapter. */
  codexFullAccess?: boolean;
  hasListedMcpTools?: () => boolean;
  mcpStartupTimeoutMs?: number;
  catalogTimeoutMs?: number;
  mcpUrl: string;
  mcpServerName?: string;
  permissionGate?: PermissionGate;
  allowedToolNames?: ReadonlySet<string> | readonly string[];
  shutdownGraceMs?: number;
  stdioShimCommand?: string;
  stdioShimArgs?: readonly string[];
  extraEnv?: Record<string, string>;
  callbacks?: AcpSessionRunnerCallbacks;
}

export interface AcpRunResult {
  acpSessionId: string;
  stopReason: PromptResponse["stopReason"];
  finalMessage: string;
  researchOverview?: unknown;
  stderr: string;
  initializeResponse: InitializeResponse;
  newSessionResponse: NewSessionResponse;
}

export class AcpRunnerError extends Error {
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;

  constructor(
    message: string,
    options?: {
      stderr?: string;
      exitCode?: number | null;
      signal?: NodeJS.Signals | null;
      cause?: unknown;
    },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "AcpRunnerError";
    this.stderr = options?.stderr ?? "";
    this.exitCode = options?.exitCode ?? null;
    this.signal = options?.signal ?? null;
  }
}

/**
 * Builds a sanitized child environment that strips any Bridge-managed datasource secrets
 * so Longbridge credentials or SEC User-Agent never leak into ACP Agent processes.
 */
export function buildSafeAgentEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  extraEnv?: Record<string, string>,
): Record<string, string> {
  const safe: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    if (SENSITIVE_ENV_KEYS.has(key)) continue;
    if (SENSITIVE_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
    safe[key] = value;
  }
  if (extraEnv !== undefined) {
    for (const [key, value] of Object.entries(extraEnv)) {
      if (SENSITIVE_ENV_KEYS.has(key)) continue;
      if (SENSITIVE_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
      safe[key] = value;
    }
  }
  return safe;
}

function resolveDefaultStdioShim(): { command: string; args: string[] } {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const jsShim = resolve(currentDir, "../mcp/stdio-shim.js");
  if (existsSync(jsShim)) {
    return { command: process.execPath, args: [jsShim] };
  }
  const tsShim = resolve(currentDir, "../mcp/stdio-shim.ts");
  if (existsSync(tsShim)) {
    // The agent and its shim start outside the repository; resolve tsx before changing cwd.
    return {
      command: process.execPath,
      args: ["--import", createRequire(import.meta.url).resolve("tsx"), tsShim],
    };
  }
  return { command: process.execPath, args: [jsShim] };
}

function buildMcpServerConfig(options: AcpSessionRunnerOptions, serverName: string): McpServer {
  if (options.mcpTransport === "http") {
    return {
      type: "http",
      name: serverName,
      url: options.mcpUrl,
      headers: [],
    };
  }

  const defaultShim = resolveDefaultStdioShim();
  const command = options.stdioShimCommand ?? defaultShim.command;
  const args = options.stdioShimArgs ? [...options.stdioShimArgs] : defaultShim.args;

  return {
    name: serverName,
    command,
    args,
    env: [{ name: "ANCHOR_MCP_URL", value: options.mcpUrl }],
  };
}

const CODEX_FULL_ACCESS_MODE = "agent-full-access";

function buildCodexEnv(
  options: AcpSessionRunnerOptions,
  env: Record<string, string>,
): Record<string, string> {
  if (options.mcpTransport !== "stdio") {
    throw new AcpRunnerError("Codex Full Access requires the Anchor stdio MCP transport");
  }
  // Only the Bridge-owned server gets automatic MCP approval. The Bridge itself
  // still enforces its per-run tool catalogue, delegation rules and read-only proxy.
  // Do not forward ambient CODEX_CONFIG (which may contain private config or
  // overlapping server entries) to the adapter's diagnostic/config path.
  const shim = resolveDefaultStdioShim();
  env.CODEX_CONFIG = JSON.stringify({
    mcp_servers: {
      [DEFAULT_ALLOWED_MCP_SERVER_NAME]: {
        command: shim.command,
        args: shim.args,
        env_vars: ["ANCHOR_MCP_URL"],
        enabled: true,
        required: true,
        default_tools_approval_mode: "approve",
      },
    },
  });
  env.ANCHOR_MCP_URL = options.mcpUrl;
  const { APP_SERVER_LOGS: _logs, ...safeEnv } = env;
  return safeEnv;
}

async function confirmCodexFullAccess(
  connection: ClientConnection,
  session: NewSessionResponse,
): Promise<void> {
  const modes = session.configOptions?.filter((option) => option.id === "mode") ?? [];
  const mode = modes.length === 1 ? modes[0] : undefined;
  if (
    mode?.type !== "select" ||
    mode.options
      .flatMap((option) => ("options" in option ? option.options : [option]))
      .filter((option) => option.value === CODEX_FULL_ACCESS_MODE).length !== 1
  ) {
    throw new AcpRunnerError("Codex Full Access mode is unavailable");
  }
  const selected = await connection.agent.request("session/set_config_option", {
    sessionId: session.sessionId,
    configId: "mode",
    value: CODEX_FULL_ACCESS_MODE,
  });
  const confirmedModes = selected.configOptions.filter((option) => option.id === "mode");
  const confirmed = confirmedModes.length === 1 ? confirmedModes[0] : undefined;
  if (confirmed?.type !== "select" || confirmed.currentValue !== CODEX_FULL_ACCESS_MODE) {
    throw new AcpRunnerError("Codex Full Access mode was not confirmed");
  }
  session.configOptions = selected.configOptions;
}

function mapToolStatus(
  status: ToolCallStatus | null | undefined,
): "started" | "succeeded" | "failed" | undefined {
  switch (status) {
    case "pending":
    case "in_progress":
      return "started";
    case "completed":
      return "succeeded";
    case "failed":
      return "failed";
    default:
      return undefined;
  }
}

function isProcessGroupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function killProcessGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
      throw error;
    }
  }
}

async function waitForProcessGroupExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (isProcessGroupAlive(pid)) {
    if (Date.now() >= deadline) {
      return false;
    }
    await new Promise<void>((resolveWait) => {
      setTimeout(resolveWait, Math.min(25, Math.max(1, deadline - Date.now())));
    });
  }
  return true;
}

function appendBoundedStderr(current: string, chunk: string): string {
  if (Buffer.byteLength(current, "utf8") >= MAX_STDERR_BYTES) {
    return current;
  }
  const combined = current + chunk;
  if (Buffer.byteLength(combined, "utf8") <= MAX_STDERR_BYTES) {
    return combined;
  }
  return Buffer.from(combined, "utf8").subarray(0, MAX_STDERR_BYTES).toString("utf8");
}

/**
 * Runs a single warm ACP session in an isolated 0700 temp directory with zero fs/terminal
 * capabilities, single local Anchor MCP endpoint injection, PermissionGate enforcement,
 * and detached process-group cleanup (`SIGTERM` -> grace -> `SIGKILL`).
 */
export class AcpSessionRunner {
  private readonly options: AcpSessionRunnerOptions;
  private readonly serverName: string;
  private readonly permissionGate: PermissionGate;
  private readonly shutdownGraceMs: number;

  private workDir: string | undefined;
  private child: ChildProcess | undefined;
  private connection: ClientConnection | undefined;
  private stderrBuffer = "";
  private exitCode: number | null = null;
  private exitSignal: NodeJS.Signals | null = null;
  private terminated = false;
  private terminatePromise: Promise<void> | undefined;

  constructor(options: AcpSessionRunnerOptions) {
    this.options = options;
    this.serverName = options.mcpServerName ?? DEFAULT_ALLOWED_MCP_SERVER_NAME;
    this.shutdownGraceMs = options.shutdownGraceMs ?? DEFAULT_SHUTDOWN_GRACE_MS;
    this.permissionGate =
      options.permissionGate ??
      new PermissionGate({
        allowedMcpServerName: this.serverName,
        ...(options.allowedToolNames !== undefined
          ? { allowedToolNames: options.allowedToolNames }
          : {}),
      });
  }

  get currentWorkDir(): string | undefined {
    return this.workDir;
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  get collectedStderr(): string {
    return this.stderrBuffer;
  }

  async run(prompt: string): Promise<AcpRunResult> {
    return (await this.execute(prompt)) as AcpRunResult;
  }

  async probe(): Promise<ModelCatalog> {
    const timer = setTimeout(() => {
      void this.terminate();
    }, this.options.catalogTimeoutMs ?? 30_000);
    try {
      return (await this.execute(undefined)) as ModelCatalog;
    } finally {
      clearTimeout(timer);
      await this.terminate();
    }
  }

  private async execute(prompt: string | undefined): Promise<AcpRunResult | ModelCatalog> {
    if (this.terminated) {
      throw new AcpRunnerError("ACP session runner has already been terminated");
    }

    const safeEnv = buildSafeAgentEnv(process.env, this.options.extraEnv);
    const env = this.options.codexFullAccess ? buildCodexEnv(this.options, safeEnv) : safeEnv;

    const workDir = mkdtempSync(join(tmpdir(), "anchor-acp-"));
    chmodSync(workDir, 0o700);
    this.workDir = workDir;

    const child = spawn(this.options.command, [...this.options.args], {
      cwd: workDir,
      env,
      detached: true,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;

    let spawnError: Error | undefined;
    child.on("error", (err) => {
      spawnError = err;
    });
    child.on("exit", (code, signal) => {
      this.exitCode = code;
      this.exitSignal = signal;
    });

    // Always drain stderr to prevent pipe backpressure deadlocks and capture diagnostics.
    child.stderr?.on("data", (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      this.stderrBuffer = appendBoundedStderr(this.stderrBuffer, text);
      this.options.callbacks?.onStderr?.(text);
    });

    if (!child.stdin || !child.stdout) {
      await this.terminate();
      throw new AcpRunnerError("Failed to attach stdio pipes to ACP child process", {
        stderr: this.stderrBuffer,
      });
    }

    // Prevent unhandled EPIPE errors if the child exits while writes are in flight.
    child.stdin.on("error", () => {});

    const messageChunks: MessageChunk[] = [];
    let confirmed: NonNullable<SessionTurn["actualConfig"]> | undefined;
    let drift = false;
    let session: NewSessionResponse | undefined;
    // The SDK dispatches one incoming message per task. Track config notifications
    // already decoded but not yet dispatched, so final confirmation waits for them.
    let pendingConfigUpdates = 0;
    let configUpdateWaiter: (() => void) | undefined;
    const earlyUpdates = new Map<string, SessionConfigOption[]>();
    const currentValue = (options: SessionConfigOption[], key: string, byId = false) => {
      const matches = options.filter((o) => (byId ? o.id : o.category) === key);
      return matches.length === 1 && matches[0]?.type === "select"
        ? matches[0].currentValue
        : undefined;
    };

    const acpClient = createAcpClient({ name: "anchor-bridge" })
      .onRequest("session/request_permission", ({ params }) => {
        if (prompt === undefined) return { outcome: { outcome: "cancelled" as const } };
        const evaluation = this.permissionGate.evaluate(params);
        if (!evaluation.allowed && evaluation.deniedEvent !== undefined) {
          this.options.callbacks?.onToolDenied?.(evaluation.deniedEvent);
        }
        return evaluation.response;
      })
      .onNotification("session/update", ({ params }) => {
        if (params.update.sessionUpdate === "config_option_update") {
          pendingConfigUpdates = Math.max(0, pendingConfigUpdates - 1);
          if (pendingConfigUpdates === 0) configUpdateWaiter?.();
          const options = params.update.configOptions;
          if (!session) earlyUpdates.set(params.sessionId, options);
          else if (params.sessionId === session.sessionId) session.configOptions = options;
          if (
            session?.sessionId === params.sessionId &&
            confirmed &&
            ((confirmed.modelId !== undefined &&
              currentValue(options, "model") !== confirmed.modelId) ||
              (confirmed.effortId !== undefined &&
                currentValue(options, "thought_level") !== confirmed.effortId) ||
              (confirmed.mode !== undefined &&
                currentValue(options, "mode", true) !== confirmed.mode))
          ) {
            drift = true;
            void this.terminate().catch(() => {});
          }
        }
        if (prompt !== undefined) this.handleSessionNotification(params, messageChunks);
      });

    const stream = ndJsonStream(
      Writable.toWeb(child.stdin) as unknown as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>,
    );
    const reader = stream.readable.getReader();
    const readable = new ReadableStream<AnyMessage>({
      async start(controller) {
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if ("method" in value && value.method === "session/update" && !("id" in value)) {
              const params = value.params as Partial<SessionNotification> | undefined;
              if (params?.update?.sessionUpdate === "config_option_update") pendingConfigUpdates++;
            }
            controller.enqueue(value);
          }
          controller.close();
        } catch (error) {
          controller.error(error);
        } finally {
          reader.releaseLock();
        }
      },
      cancel: (reason) => reader.cancel(reason).catch(() => {}),
    });
    const connection = acpClient.connect({ ...stream, readable });
    const drainConfigUpdates = async () => {
      while (pendingConfigUpdates > 0) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new AcpRunnerError("ACP configuration update not confirmed")),
            1000,
          );
          configUpdateWaiter = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        configUpdateWaiter = undefined;
      }
    };
    this.connection = connection;

    try {
      const initializeResponse = await connection.agent.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: "anchor-bridge", version: "0.1.0" },
      });

      // Codex's complete server definition comes from process-local CODEX_CONFIG.
      // Sending a duplicate ACP descriptor would report a skipped server and
      // could overwrite approval fields when adapter deduplication is disabled.
      const newSessionResponse = await connection.agent.request("session/new", {
        cwd: workDir,
        mcpServers: this.options.codexFullAccess
          ? []
          : [buildMcpServerConfig(this.options, this.serverName)],
      });
      // SDK dispatches responses and notifications in wire order. A response is
      // a full snapshot and supersedes notifications received before it.
      session = newSessionResponse;
      const earlyConfig = earlyUpdates.get(session.sessionId);
      if (session.configOptions == null && earlyConfig) session.configOptions = earlyConfig;
      earlyUpdates.clear();
      await drainConfigUpdates();
      if (this.options.codexFullAccess) {
        await confirmCodexFullAccess(connection, newSessionResponse);
        await drainConfigUpdates();
        // Required startup plus proof of this run's real catalogue protects against
        // silent fallback to a same-named server from the user's native config.
        const deadline = performance.now() + (this.options.mcpStartupTimeoutMs ?? 10_000);
        while (true) {
          if (this.terminated || child.exitCode !== null || child.signalCode !== null) {
            throw new AcpRunnerError("Codex MCP startup cancelled");
          }
          if (this.options.hasListedMcpTools?.()) break;
          if (performance.now() >= deadline) {
            throw new AcpRunnerError("Codex did not connect to the current Anchor MCP endpoint");
          }
          await new Promise<void>((resolveWait) => setTimeout(resolveWait, 25));
        }
      }

      await drainConfigUpdates();
      const selection = this.options.selection ?? {};
      if (
        prompt === undefined ||
        selection.modelId !== undefined ||
        selection.effortId !== undefined ||
        newSessionResponse.configOptions?.some((o) => o.category === "model")
      ) {
        const select = (category: string) => {
          const matches =
            newSessionResponse.configOptions?.filter((o) => o.category === category) ?? [];
          if (matches.length > 1) throw new AcpRunnerError(`Ambiguous ACP ${category} option`);
          return matches[0] ? catalogSelectSchema.parse(matches[0]) : undefined;
        };
        const set = async (category: string, value: string | undefined) => {
          if (value === undefined) return;
          const item = select(category);
          if (
            !item ||
            !item.options.some((o) =>
              "options" in o ? o.options.some((v) => v.value === value) : o.value === value,
            )
          )
            throw new AcpRunnerError(`Unsupported ACP ${category} selection`);
          const response = await connection.agent.request("session/set_config_option", {
            sessionId: newSessionResponse.sessionId,
            configId: item.id,
            value,
          });
          newSessionResponse.configOptions = response.configOptions;
          if (select(category)?.currentValue !== value)
            throw new AcpRunnerError(`ACP ${category} selection not confirmed`);
          await drainConfigUpdates();
          if (select(category)?.currentValue !== value)
            throw new AcpRunnerError(`ACP ${category} selection not confirmed`);
        };
        await set("model", selection.modelId);
        await set("thought_level", selection.effortId);
        await drainConfigUpdates();
        const model = select("model");
        const effort = select("thought_level");
        if (
          !model ||
          (selection.modelId !== undefined && model.currentValue !== selection.modelId) ||
          (selection.effortId !== undefined && effort?.currentValue !== selection.effortId)
        )
          throw new AcpRunnerError("ACP model configuration not confirmed");
        if (
          this.options.codexFullAccess &&
          currentValue(newSessionResponse.configOptions ?? [], "mode", true) !==
            CODEX_FULL_ACCESS_MODE
        )
          throw new AcpRunnerError("Codex Full Access mode changed");
        if (prompt === undefined) return { model, ...(effort ? { effort } : {}) };
        confirmed = {
          modelId: model.currentValue,
          ...(effort ? { effortId: effort.currentValue } : {}),
          ...(this.options.codexFullAccess ? { mode: CODEX_FULL_ACCESS_MODE } : {}),
        };
        this.options.onConfigConfirmed?.(confirmed);
      }
      if (prompt === undefined) throw new AcpRunnerError("Model catalog unavailable");
      if (
        this.options.codexFullAccess &&
        currentValue(newSessionResponse.configOptions ?? [], "mode", true) !==
          CODEX_FULL_ACCESS_MODE
      )
        throw new AcpRunnerError("Codex Full Access mode changed");
      if (!confirmed && this.options.codexFullAccess) {
        confirmed = { mode: CODEX_FULL_ACCESS_MODE };
        this.options.onConfigConfirmed?.(confirmed);
      }
      if (this.terminated || drift) throw new AcpRunnerError("ACP configuration cancelled");
      const promptResponse = await connection.agent.request("session/prompt", {
        sessionId: newSessionResponse.sessionId,
        prompt: [{ type: "text", text: prompt }],
      });

      await drainConfigUpdates();
      if (drift) throw new AcpRunnerError("ACP configuration drift");
      return {
        acpSessionId: newSessionResponse.sessionId,
        stopReason: promptResponse.stopReason,
        finalMessage: extractFinalReport(messageChunks),
        researchOverview: extractResearchOverview(messageChunks),
        stderr: this.stderrBuffer,
        initializeResponse,
        newSessionResponse,
      };
    } catch (error) {
      const cause = spawnError ?? error;
      const baseMessage = drift
        ? "ACP configuration drift"
        : cause instanceof Error
          ? cause.message
          : String(cause);
      throw new AcpRunnerError(baseMessage, {
        stderr: this.stderrBuffer,
        exitCode: this.exitCode,
        signal: this.exitSignal,
        cause,
      });
    } finally {
      await this.terminate();
    }
  }

  private handleSessionNotification(
    notification: SessionNotification,
    messageChunks: MessageChunk[],
  ): void {
    const update = notification.update;
    switch (update.sessionUpdate) {
      case "agent_message_chunk": {
        if (update.content.type === "text" && update.content.text.length > 0) {
          const metadata = update._meta;
          const messageId =
            ("messageId" in update ? update.messageId : undefined) ?? metadata?.messageId;
          messageChunks.push({
            text: update.content.text,
            ...(typeof messageId === "string" ? { messageId } : {}),
          });
          this.options.callbacks?.onAgentDelta?.({
            stream: "message",
            text: update.content.text,
          });
        }
        break;
      }
      case "agent_thought_chunk": {
        if (update.content.type === "text" && update.content.text.length > 0) {
          this.options.callbacks?.onAgentDelta?.({
            stream: "thought",
            text: update.content.text,
          });
        }
        break;
      }
      case "tool_call": {
        const status = mapToolStatus(update.status);
        const toolName =
          typeof update.name === "string" && update.name.length > 0
            ? update.name
            : update.title.length > 0
              ? update.title
              : undefined;
        this.options.callbacks?.onToolCallUpdate?.({
          callId: update.toolCallId,
          ...(toolName !== undefined ? { toolName } : {}),
          ...(status !== undefined ? { status } : {}),
        });
        break;
      }
      case "tool_call_update": {
        const status = mapToolStatus(update.status);
        const toolName =
          typeof update.name === "string" && update.name.length > 0
            ? update.name
            : typeof update.title === "string" && update.title.length > 0
              ? update.title
              : undefined;
        this.options.callbacks?.onToolCallUpdate?.({
          callId: update.toolCallId,
          ...(toolName !== undefined ? { toolName } : {}),
          ...(status !== undefined ? { status } : {}),
        });
        break;
      }
      default:
        break;
    }
  }

  async terminate(): Promise<void> {
    if (this.terminatePromise !== undefined) {
      return this.terminatePromise;
    }
    this.terminated = true;

    this.terminatePromise = (async () => {
      const conn = this.connection;
      this.connection = undefined;
      if (conn !== undefined) {
        try {
          conn.close();
        } catch {
          // Ignore close errors during teardown.
        }
      }

      const child = this.child;
      this.child = undefined;
      if (child !== undefined) {
        try {
          child.stdin?.end();
        } catch {
          // Ignore stdin errors during teardown.
        }
        const pid = child.pid;
        if (pid !== undefined) {
          killProcessGroup(pid, "SIGTERM");
          const exited = await waitForProcessGroupExit(pid, this.shutdownGraceMs);
          if (!exited) {
            killProcessGroup(pid, "SIGKILL");
            await waitForProcessGroupExit(pid, 1_000);
          }
        }
      }

      const dir = this.workDir;
      this.workDir = undefined;
      if (dir !== undefined) {
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
          // Ignore cleanup errors if already removed.
        }
      }
    })();

    return this.terminatePromise;
  }
}

import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  type ClientConnection,
  type InitializeResponse,
  type McpServer,
  type NewSessionResponse,
  PROTOCOL_VERSION,
  type PromptResponse,
  type SessionNotification,
  type ToolCallStatus,
  client as createAcpClient,
  ndJsonStream,
} from "@agentclientprotocol/sdk";
import type { AgentMcpTransport } from "./agent-profiles.js";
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
  command: string;
  args: readonly string[];
  mcpTransport: AgentMcpTransport;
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
    return { command: process.execPath, args: ["--import", "tsx", tsShim] };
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
    if (this.terminated) {
      throw new AcpRunnerError("ACP session runner has already been terminated");
    }

    const workDir = mkdtempSync(join(tmpdir(), "anchor-acp-"));
    chmodSync(workDir, 0o700);
    this.workDir = workDir;

    const child = spawn(this.options.command, [...this.options.args], {
      cwd: workDir,
      env: buildSafeAgentEnv(process.env, this.options.extraEnv),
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

    const messageChunks: string[] = [];

    const acpClient = createAcpClient({ name: "anchor-bridge" })
      .onRequest("session/request_permission", ({ params }) => {
        const evaluation = this.permissionGate.evaluate(params);
        if (!evaluation.allowed && evaluation.deniedEvent !== undefined) {
          this.options.callbacks?.onToolDenied?.(evaluation.deniedEvent);
        }
        return evaluation.response;
      })
      .onNotification("session/update", ({ params }) => {
        this.handleSessionNotification(params, messageChunks);
      });

    const stream = ndJsonStream(
      Writable.toWeb(child.stdin) as unknown as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>,
    );
    const connection = acpClient.connect(stream);
    this.connection = connection;

    try {
      const initializeResponse = await connection.agent.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: "anchor-bridge", version: "0.1.0" },
      });

      const mcpServer = buildMcpServerConfig(this.options, this.serverName);
      const newSessionResponse = await connection.agent.request("session/new", {
        cwd: workDir,
        mcpServers: [mcpServer],
      });

      const promptResponse = await connection.agent.request("session/prompt", {
        sessionId: newSessionResponse.sessionId,
        prompt: [{ type: "text", text: prompt }],
      });

      return {
        acpSessionId: newSessionResponse.sessionId,
        stopReason: promptResponse.stopReason,
        finalMessage: messageChunks.join(""),
        stderr: this.stderrBuffer,
        initializeResponse,
        newSessionResponse,
      };
    } catch (error) {
      const cause = spawnError ?? error;
      const baseMessage = cause instanceof Error ? cause.message : String(cause);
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
    messageChunks: string[],
  ): void {
    const update = notification.update;
    switch (update.sessionUpdate) {
      case "agent_message_chunk": {
        if (update.content.type === "text" && update.content.text.length > 0) {
          messageChunks.push(update.content.text);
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

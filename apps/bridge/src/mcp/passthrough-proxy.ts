import { type ChildProcess, spawn } from "node:child_process";
import type { EvidenceId, EvidenceRecord } from "@anchor/shared";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { CallToolResultSchema, ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { redactCredentialPayload, redactCredentialText } from "../config/credential-redaction.js";
import {
  LONGPORT_HOSTED_URL,
  LONGPORT_TOOL_PREFIX,
  isLongportToolAllowed,
  longportMcpPreset,
} from "../config/mcp-presets.js";
import type { AnchorRepository } from "../db/repository.js";

export const MAX_PROXY_PREVIEW_BYTES = 12 * 1024;
export const DEFAULT_SHUTDOWN_GRACE_MS = 5000;
const UPSTREAM_TIMEOUT_MS = 8000;

export class ToolNotAllowedError extends Error {
  readonly toolName: string;

  constructor(toolName: string, message?: string) {
    super(
      message ??
        `Tool "${toolName}" is not permitted by the read-only proxy allowlist and has been rejected.`,
    );
    this.name = "ToolNotAllowedError";
    this.toolName = toolName;
  }
}

export interface UpstreamMcpTool {
  name: string;
  description?: string | undefined;
  inputSchema: {
    type: "object";
    properties?: Record<string, object> | undefined;
    required?: string[] | undefined;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface UpstreamToolCallResult {
  content?: readonly Record<string, unknown>[] | undefined;
  structuredContent?: Record<string, unknown> | undefined;
  isError?: boolean | undefined;
  [key: string]: unknown;
}

export interface UpstreamMcpClient {
  listTools(): Promise<{ tools: UpstreamMcpTool[] }>;
  callTool(params: {
    name: string;
    arguments?: Record<string, unknown> | undefined;
  }): Promise<UpstreamToolCallResult>;
  close(): Promise<void>;
}

export class ProxyRunInactiveError extends Error {
  readonly errorCode: "RUN_CANCELLED" | "RUN_EXPIRED";

  constructor(errorCode: "RUN_CANCELLED" | "RUN_EXPIRED" = "RUN_EXPIRED") {
    super(
      errorCode === "RUN_CANCELLED"
        ? "MCP run was cancelled before the upstream result could be recorded."
        : "MCP run expired before the upstream result could be recorded.",
    );
    this.errorCode = errorCode;
  }
}

export interface PassthroughRunContext {
  readonly sessionId: string;
  readonly runId: string;
  readonly turnId?: string | undefined;
  readonly generation: number;
}

export interface ProxyToolCallResult {
  evidenceId: EvidenceId;
  record: EvidenceRecord;
  isError: boolean;
  truncated: boolean;
  previewText: string;
}

export interface PassthroughMcpProxyOptions {
  repository: Pick<AnchorRepository, "recordEvidence">;
  client: UpstreamMcpClient;
  prefix?: string | undefined;
  isToolAllowed?: ((upstreamToolName: string) => boolean) | undefined;
  sourceNamespace?: string | undefined;
  providerLabel?: string | undefined;
  maxTools?: number | undefined;
  maxPreviewBytes?: number | undefined;
  now?: (() => string) | undefined;
  secrets?: (() => readonly string[]) | undefined;
  onConnectionFailure?: ((error: unknown) => void) | undefined;
}

export interface ConnectStreamableHttpProxyOptions
  extends Omit<ConnectStdioProxyOptions, "env" | "command" | "args" | "onStderr" | "cwd"> {
  endpointUrl: string | URL;
  headers?: Record<string, string> | undefined;
  providerLabel?: string | undefined;
  maxTools?: number | undefined;
  fetch?: typeof fetch | undefined;
}

export interface ConnectStdioProxyOptions {
  repository: Pick<AnchorRepository, "recordEvidence">;
  command?: string | undefined;
  args?: readonly string[] | undefined;
  /**
   * Bridge-injected environment variables (e.g. from `CredentialsStore.buildLongportEnv()`).
   * Merged on top of `getDefaultEnvironment()` exclusively for the external MCP child process.
   */
  env?: Record<string, string> | undefined;
  cwd?: string | undefined;
  prefix?: string | undefined;
  isToolAllowed?: ((upstreamToolName: string) => boolean) | undefined;
  sourceNamespace?: string | undefined;
  maxPreviewBytes?: number | undefined;
  /** Grace period in ms between process-group SIGTERM and SIGKILL on close (default: 5000ms). */
  shutdownGraceMs?: number | undefined;
  /** Optional bounded stderr consumer; stderr is always drained to prevent pipe backpressure. */
  onStderr?: ((chunk: string) => void) | undefined;
  clientInfo?: { name: string; version: string } | undefined;
  signal?: AbortSignal | undefined;
  secrets?: (() => readonly string[]) | undefined;
  onConnectionFailure?: ((error: unknown) => void) | undefined;
  now?: (() => string) | undefined;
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
    await new Promise<void>((resolve) => {
      setTimeout(resolve, Math.min(25, Math.max(1, deadline - Date.now())));
    });
  }
  return true;
}

interface DetachedStdioTransportOptions {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd?: string | undefined;
  shutdownGraceMs: number;
  onStderr?: ((chunk: string) => void) | undefined;
}

/**
 * Lightweight detached stdio MCP client transport.
 * Spawns the external MCP server in its own process group (`detached: true`, `shell: false`),
 * drains `stderr` to prevent backpressure deadlocks, and terminates the entire process group
 * with `SIGTERM` -> grace timeout -> `SIGKILL` on `close()`.
 */
class DetachedStdioClientTransport implements Transport {
  private readonly options: DetachedStdioTransportOptions;
  private readonly readBuffer = new ReadBuffer();
  private child: ChildProcess | undefined;
  private closed = false;
  private closing: Promise<void> | undefined;

  onclose?: (() => void) | undefined;
  onerror?: ((error: Error) => void) | undefined;
  onmessage?: ((message: JSONRPCMessage) => void) | undefined;

  constructor(options: DetachedStdioTransportOptions) {
    this.options = options;
  }

  async start(): Promise<void> {
    if (this.child) {
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const child = spawn(this.options.command, this.options.args, {
        env: this.options.env,
        ...(this.options.cwd !== undefined ? { cwd: this.options.cwd } : {}),
        stdio: ["pipe", "pipe", "pipe"],
        detached: true,
        shell: false,
      });
      this.child = child;

      let settled = false;
      child.once("spawn", () => {
        settled = true;
        resolve();
      });
      child.once("error", (error) => {
        if (!settled) {
          settled = true;
          reject(error);
          return;
        }
        this.onerror?.(error);
      });
      child.once("exit", () => {
        if (!this.closed) {
          this.onclose?.();
          void this.close().catch(() => undefined);
        }
      });

      child.stdin?.on("error", (error) => this.onerror?.(error));
      child.stdout?.on("data", (chunk: Buffer) => {
        this.readBuffer.append(chunk);
        this.drainReadBuffer();
      });

      if (this.options.onStderr) {
        const onStderr = this.options.onStderr;
        child.stderr?.setEncoding("utf8");
        child.stderr?.on("data", (chunk: string) => {
          onStderr(chunk);
        });
      }
      // Always drain stderr so verbose MCP servers can never deadlock on pipe buffer limits.
      child.stderr?.resume();
    });
  }

  private drainReadBuffer(): void {
    while (true) {
      try {
        const message = this.readBuffer.readMessage();
        if (message === null) {
          break;
        }
        this.onmessage?.(message);
      } catch (error) {
        this.onerror?.(error instanceof Error ? error : new Error(String(error)));
      }
    }
  }

  async send(message: JSONRPCMessage): Promise<void> {
    const stdin = this.child?.stdin;
    if (!stdin || stdin.destroyed) {
      throw new Error("External MCP stdio transport is not connected");
    }
    const serialized = serializeMessage(message);
    await new Promise<void>((resolve, reject) => {
      stdin.write(serialized, (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }

  close(): Promise<void> {
    this.closing ??= this.closeTransport();
    return this.closing;
  }

  private async closeTransport(): Promise<void> {
    this.closed = true;
    const child = this.child;
    this.child = undefined;

    if (child) {
      child.stdin?.end();
      const pid = child.pid;
      if (pid !== undefined) {
        killProcessGroup(pid, "SIGTERM");
        const exited = await waitForProcessGroupExit(pid, this.options.shutdownGraceMs);
        if (!exited) {
          killProcessGroup(pid, "SIGKILL");
          await waitForProcessGroupExit(pid, 1000);
        }
      }
    }

    this.readBuffer.clear();
    this.onclose?.();
  }
}

function extractTextBlocks(content: readonly Record<string, unknown>[] | undefined): string[] {
  if (!content) {
    return [];
  }
  const texts: string[] = [];
  for (const item of content) {
    if (item.type === "text" && typeof item.text === "string") {
      texts.push(item.text);
    }
  }
  return texts;
}

function extractRawPayload(result: UpstreamToolCallResult): unknown {
  if (result.structuredContent !== undefined) {
    return result.structuredContent;
  }

  const texts = extractTextBlocks(result.content);
  if (texts.length === 1) {
    const onlyText = texts[0] as string;
    try {
      return JSON.parse(onlyText) as unknown;
    } catch {
      return { text: onlyText };
    }
  }

  if (texts.length > 1) {
    return { texts, content: result.content };
  }

  return result.content !== undefined ? { content: result.content } : result;
}

function extractErrorSummary(result: UpstreamToolCallResult, toolName: string): string {
  const texts = extractTextBlocks(result.content)
    .map((text) => text.trim())
    .filter((text) => text.length > 0);
  if (texts.length > 0) {
    return texts.join("\n");
  }
  return `Upstream tool "${toolName}" returned an error response.`;
}

function trimSafeSlice(text: string, end: number): string {
  let safeEnd = Math.max(0, Math.min(end, text.length));
  if (safeEnd > 0 && safeEnd < text.length) {
    const code = text.charCodeAt(safeEnd - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      safeEnd -= 1;
    }
  }
  return text.slice(0, safeEnd);
}

function sliceUtf8ToMaxBytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) {
    return text;
  }
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (Buffer.byteLength(trimSafeSlice(text, mid), "utf8") <= maxBytes) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return trimSafeSlice(text, lo);
}

function formatDataPreview(
  record: EvidenceRecord,
  rawPayload: unknown,
  maxPreviewBytes: number,
): { truncated: boolean; previewText: string } {
  const fullEnvelope = {
    evidenceId: record.evidenceId,
    source: record.source,
    asOf: record.asOf,
    truncated: false,
    data: rawPayload,
  };
  const serialized = JSON.stringify(fullEnvelope);
  const totalBytes = Buffer.byteLength(serialized, "utf8");
  if (totalBytes <= maxPreviewBytes) {
    return { truncated: false, previewText: serialized };
  }

  const hint = `Output truncated to <= ${maxPreviewBytes} bytes (${totalBytes} bytes total). Use get_evidence("${record.evidenceId}", path) to read specific fields or slices.`;
  const base = {
    evidenceId: record.evidenceId,
    source: record.source,
    asOf: record.asOf,
    truncated: true,
    totalBytes,
    hint,
    preview: "",
  };
  if (Buffer.byteLength(JSON.stringify(base), "utf8") > maxPreviewBytes) {
    const minimal = JSON.stringify({
      evidenceId: record.evidenceId,
      truncated: true,
      hint: `Use get_evidence("${record.evidenceId}", path)`,
    });
    return { truncated: true, previewText: sliceUtf8ToMaxBytes(minimal, maxPreviewBytes) };
  }

  const rawText = JSON.stringify(rawPayload) ?? "null";
  let lo = 0;
  let hi = rawText.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = JSON.stringify({ ...base, preview: trimSafeSlice(rawText, mid) });
    if (Buffer.byteLength(candidate, "utf8") <= maxPreviewBytes) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  return {
    truncated: true,
    previewText: JSON.stringify({ ...base, preview: trimSafeSlice(rawText, lo) }),
  };
}

function formatDataGapPreview(
  record: EvidenceRecord,
  errorSummary: string,
  maxPreviewBytes: number,
): { truncated: boolean; previewText: string } {
  const fullEnvelope = {
    evidenceId: record.evidenceId,
    kind: "data_gap" as const,
    source: record.source,
    asOf: record.asOf,
    error: errorSummary,
  };
  const serialized = JSON.stringify(fullEnvelope);
  if (Buffer.byteLength(serialized, "utf8") <= maxPreviewBytes) {
    return { truncated: false, previewText: serialized };
  }

  const base = {
    evidenceId: record.evidenceId,
    kind: "data_gap" as const,
    source: record.source,
    asOf: record.asOf,
    truncated: true,
    hint: `Error details truncated. Use get_evidence("${record.evidenceId}") for full payload.`,
    error: "",
  };
  if (Buffer.byteLength(JSON.stringify(base), "utf8") > maxPreviewBytes) {
    const minimal = JSON.stringify({
      evidenceId: record.evidenceId,
      kind: "data_gap" as const,
      truncated: true,
    });
    return { truncated: true, previewText: sliceUtf8ToMaxBytes(minimal, maxPreviewBytes) };
  }
  let lo = 0;
  let hi = errorSummary.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = JSON.stringify({ ...base, error: trimSafeSlice(errorSummary, mid) });
    if (Buffer.byteLength(candidate, "utf8") <= maxPreviewBytes) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  return {
    truncated: true,
    previewText: JSON.stringify({ ...base, error: trimSafeSlice(errorSummary, lo) }),
  };
}

function adaptSdkClient(client: Client, close = () => client.close()): UpstreamMcpClient {
  return {
    listTools: async () => {
      const tools: UpstreamMcpTool[] = [];
      const seen = new Set<string>();
      const signal = AbortSignal.timeout(UPSTREAM_TIMEOUT_MS);
      let cursor: string | undefined;
      do {
        const response = await client.listTools(cursor ? { cursor } : {}, {
          timeout: UPSTREAM_TIMEOUT_MS,
          signal,
        });
        tools.push(...(response.tools as UpstreamMcpTool[]));
        cursor = response.nextCursor;
        if (cursor && (seen.has(cursor) || seen.size >= 20))
          throw new Error("Invalid upstream tool pagination");
        if (cursor) seen.add(cursor);
      } while (cursor);
      return { tools };
    },
    callTool: async (params) => {
      const response = await client.callTool(
        {
          name: params.name,
          ...(params.arguments !== undefined ? { arguments: params.arguments } : {}),
        },
        CallToolResultSchema,
        { timeout: UPSTREAM_TIMEOUT_MS },
      );
      return response as UpstreamToolCallResult;
    },
    close,
  };
}

/**
 * Thin Passthrough MCP Proxy for optional external broker MCP servers (e.g. `longport-mcp`).
 * Enforces physical allowlist filtering on `tools/list`, hard-rejects non-allowlisted tools
 * on `tools/call`, persists every upstream response into SQLite as `ev_<8hex>`, truncates
 * previews to <= 12 KB, and records upstream failures as `data_gap` evidence without
 * crashing the research session.
 */
export class PassthroughMcpProxy {
  private readonly repository: Pick<AnchorRepository, "recordEvidence">;
  private readonly client: UpstreamMcpClient;
  private readonly prefix: string;
  private readonly isToolAllowed: (upstreamToolName: string) => boolean;
  private readonly sourceNamespace: string;
  private readonly providerLabel: string;
  private readonly maxTools: number | undefined;
  private readonly maxPreviewBytes: number;
  private readonly now: () => string;
  private closed = false;
  private catalog: UpstreamMcpTool[] | undefined;
  private listing: Promise<UpstreamMcpTool[]> | undefined;
  private closing: Promise<void> | undefined;
  private readonly secrets: () => readonly string[];
  private readonly onConnectionFailure: ((error: unknown) => void) | undefined;

  constructor(options: PassthroughMcpProxyOptions) {
    this.repository = options.repository;
    this.client = options.client;
    this.prefix = options.prefix ?? LONGPORT_TOOL_PREFIX;
    this.isToolAllowed = options.isToolAllowed ?? isLongportToolAllowed;
    this.sourceNamespace = options.sourceNamespace ?? "longport";
    this.providerLabel = options.providerLabel ?? "Longbridge";
    this.maxTools = options.maxTools;
    this.maxPreviewBytes = options.maxPreviewBytes ?? MAX_PROXY_PREVIEW_BYTES;
    this.now = options.now ?? (() => new Date().toISOString());
    this.secrets = options.secrets ?? (() => []);
    this.onConnectionFailure = options.onConnectionFailure;
  }

  /**
   * Spawns an external stdio MCP server (defaulting to `longport-mcp`) with Bridge-injected
   * credentials and connects an `@modelcontextprotocol/sdk` `Client`.
   */
  static async connectStdio(options: ConnectStdioProxyOptions): Promise<PassthroughMcpProxy> {
    const command = options.command ?? longportMcpPreset.command;
    const args = options.args ? [...options.args] : [...longportMcpPreset.args];
    const env: Record<string, string> = {
      ...getDefaultEnvironment(),
      ...(options.env ?? {}),
    };

    const transport = new DetachedStdioClientTransport({
      command,
      args,
      env,
      shutdownGraceMs: options.shutdownGraceMs ?? DEFAULT_SHUTDOWN_GRACE_MS,
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.onStderr !== undefined
        ? {
            onStderr: (chunk) => {
              // A stream can split credential values at chunk boundaries. Suppress the entire
              // untrusted stream when credentials are injected.
              if (
                !options.secrets &&
                !Object.keys(options.env ?? {}).some((key) =>
                  /(?:key|secret|token|password|credential)/i.test(key),
                )
              )
                options.onStderr?.(chunk);
            },
          }
        : {}),
    });

    const client = new Client(
      options.clientInfo ?? { name: "anchor-bridge-passthrough", version: "0.1.0" },
    );

    client.onclose = () => options.onConnectionFailure?.(new Error("Upstream connection closed"));
    client.onerror = (error) => options.onConnectionFailure?.(error);
    const abort = () => {
      void transport.close().catch(() => undefined);
    };
    options.signal?.addEventListener("abort", abort, { once: true });
    try {
      options.signal?.throwIfAborted();
      await client.connect(transport, {
        timeout: UPSTREAM_TIMEOUT_MS,
        ...(options.signal ? { signal: options.signal } : {}),
      });
    } catch (error) {
      await transport.close().catch(() => undefined);
      throw error;
    } finally {
      options.signal?.removeEventListener("abort", abort);
    }

    return new PassthroughMcpProxy({
      repository: options.repository,
      client: adaptSdkClient(client, () => transport.close()),
      secrets: options.secrets ?? (() => Object.values(options.env ?? {})),
      onConnectionFailure: options.onConnectionFailure,
      prefix: options.prefix,
      isToolAllowed: options.isToolAllowed,
      sourceNamespace: options.sourceNamespace,
      maxPreviewBytes: options.maxPreviewBytes,
      now: options.now,
    });
  }

  static async connectStreamableHttp(
    options: ConnectStreamableHttpProxyOptions,
  ): Promise<PassthroughMcpProxy> {
    const endpoint = new URL(options.endpointUrl);
    const providerLabel = options.providerLabel ?? "Upstream MCP";
    const headers = options.headers ? { ...options.headers } : undefined;
    const transport = new StreamableHTTPClientTransport(endpoint, {
      requestInit: {
        ...(headers ? { headers } : {}),
        redirect: "error",
      },
      fetch: async (url, init) => {
        if (new URL(url).href !== endpoint.href) {
          throw new Error(`Unexpected ${providerLabel} endpoint`);
        }
        const response = await (options.fetch ?? fetch)(url, {
          ...init,
          redirect: "error",
          signal: AbortSignal.any([
            ...(init?.signal ? [init.signal] : []),
            ...(options.signal && init?.method !== "DELETE" ? [options.signal] : []),
            ...(init?.method === "GET" ? [] : [AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)]),
          ]),
        });
        if (response.status >= 300 && response.status < 400) {
          await response.body?.cancel();
          throw new Error(`Unexpected ${providerLabel} redirect (HTTP ${response.status})`);
        }
        if (response.status === 401 || response.status === 403) {
          await response.body?.cancel();
          const error = new StreamableHTTPError(
            response.status,
            `${providerLabel} authorization denied`,
          );
          if (init?.method === "GET") options.onConnectionFailure?.(error);
          throw error;
        }
        return response;
      },
    });
    const client = new Client(
      options.clientInfo ?? { name: "anchor-bridge-passthrough", version: "0.1.0" },
    );
    try {
      await client.connect(transport, {
        timeout: UPSTREAM_TIMEOUT_MS,
        ...(options.signal ? { signal: options.signal } : {}),
      });
    } catch (error) {
      await transport.close().catch(() => undefined);
      throw error;
    }
    return new PassthroughMcpProxy({
      repository: options.repository,
      client: adaptSdkClient(client, async () => {
        try {
          if (transport.sessionId) await transport.terminateSession();
        } catch {
          // Session may already be expired. Always close the local transport.
        } finally {
          await transport.close();
        }
      }),
      secrets: options.secrets ?? (() => Object.values(headers ?? {})),
      prefix: options.prefix,
      isToolAllowed: options.isToolAllowed,
      sourceNamespace: options.sourceNamespace,
      providerLabel,
      maxTools: options.maxTools,
      maxPreviewBytes: options.maxPreviewBytes,
      onConnectionFailure: options.onConnectionFailure,
      now: options.now,
    });
  }

  static async connectHosted(
    options: Omit<ConnectStdioProxyOptions, "env" | "command" | "args" | "onStderr" | "cwd"> & {
      accessToken: string;
      fetch?: typeof fetch | undefined;
    },
  ): Promise<PassthroughMcpProxy> {
    const { accessToken, ...rest } = options;
    return PassthroughMcpProxy.connectStreamableHttp({
      ...rest,
      endpointUrl: LONGPORT_HOSTED_URL,
      headers: { Authorization: `Bearer ${accessToken}` },
      providerLabel: "Longbridge",
      secrets: options.secrets ?? (() => [accessToken]),
    });
  }

  /**
   * Lists upstream tools physically filtered through the read-only allowlist and prefixed
   * with `this.prefix` (default: `longport_`).
   */
  listAllowedTools(): Promise<UpstreamMcpTool[]> {
    if (this.closed) return Promise.resolve([]);
    if (!this.listing) {
      this.listing = this.fetchAllowedTools().finally(() => {
        this.listing = undefined;
      });
    }
    return this.listing;
  }

  private async fetchAllowedTools(): Promise<UpstreamMcpTool[]> {
    this.catalog = undefined;
    try {
      const response = await this.client.listTools();
      if (this.closed) return [];
      const allowed = response.tools
        .filter((tool) => this.isToolAllowed(tool.name))
        .map((tool) => ({
          name: this.prefix + tool.name,
          ...(tool.description !== undefined
            ? { description: redactCredentialText(tool.description, this.secrets()) }
            : {}),
          inputSchema: redactCredentialPayload(
            tool.inputSchema,
            this.secrets(),
          ) as UpstreamMcpTool["inputSchema"],
        }));
      this.catalog =
        this.maxTools !== undefined ? allowed.slice(0, Math.max(0, this.maxTools)) : allowed;
      return this.catalog;
    } catch (error) {
      this.onConnectionFailure?.(error);
      throw error;
    }
  }

  /**
   * Direct read-only upstream call (for non-session features like Portfolio Sync).
   * Still strictly enforces `isToolAllowed` allowlist — write/order tools are rejected.
   */
  async callReadonlyDirect(
    upstreamToolName: string,
    args: Record<string, unknown> = {},
  ): Promise<UpstreamToolCallResult> {
    if (!this.isToolAllowed(upstreamToolName)) {
      throw new ToolNotAllowedError(upstreamToolName);
    }
    return await this.client.callTool({ name: upstreamToolName, arguments: args });
  }

  /**
   * Forwards an allowlisted prefixed tool call to the upstream MCP server, persists the
   * result (or failure as `data_gap`) into SQLite, invokes `onEvidenceRecorded`, and
   * returns a preview truncated to <= 12 KB.
   * Throws `ToolNotAllowedError` before touching upstream if the tool is not allowlisted.
   */
  async callTool(
    sessionId: string,
    prefixedToolName: string,
    args: Record<string, unknown> = {},
    onEvidenceRecorded?: (record: EvidenceRecord) => void,
    runContextOrCheck?:
      | (() => void)
      | ((context: PassthroughRunContext) => void)
      | PassthroughRunContext
      | undefined,
    runLifecycleCheck?: ((context: PassthroughRunContext) => void) | undefined,
  ): Promise<ProxyToolCallResult> {
    const runContext = typeof runContextOrCheck === "object" ? runContextOrCheck : undefined;
    const requestContext = Object.freeze({
      sessionId: runContext?.sessionId ?? sessionId,
      runId: runContext?.runId ?? "direct",
      ...(runContext?.turnId !== undefined ? { turnId: runContext.turnId } : {}),
      generation: runContext?.generation ?? 0,
    }) satisfies PassthroughRunContext;
    if (requestContext.sessionId !== sessionId) {
      throw new Error("Passthrough request session does not match its run context.");
    }
    const assertRunActive = () => {
      if (runLifecycleCheck !== undefined) {
        runLifecycleCheck(requestContext);
      } else if (typeof runContextOrCheck === "function") {
        runContextOrCheck(requestContext);
      }
    };
    assertRunActive();
    if (!prefixedToolName.startsWith(this.prefix)) {
      throw new ToolNotAllowedError(prefixedToolName);
    }

    const upstreamToolName = prefixedToolName.slice(this.prefix.length);
    if (this.closed || !this.isToolAllowed(upstreamToolName)) {
      throw new ToolNotAllowedError(prefixedToolName);
    }

    const catalog = this.catalog ?? (await this.listAllowedTools());
    assertRunActive();
    if (this.closed || !catalog.some((tool) => tool.name === prefixedToolName)) {
      throw new ToolNotAllowedError(prefixedToolName);
    }
    const sanitize = <T>(value: T): T => redactCredentialPayload(value, this.secrets()) as T;
    const timestamp = this.now();
    const source = `${this.sourceNamespace}:${upstreamToolName}`;

    let upstreamResult: UpstreamToolCallResult;
    try {
      upstreamResult = sanitize(
        await this.client.callTool({
          name: upstreamToolName,
          arguments: args,
        }),
      );
      assertRunActive();
      if (this.closed) throw new Error(`${this.providerLabel} configuration changed`);
    } catch (error) {
      assertRunActive();
      const errorMessage = redactCredentialText(
        error instanceof Error
          ? error.message
          : typeof error === "string"
            ? error
            : (JSON.stringify(sanitize(error)) ?? "Upstream call failed"),
        this.secrets(),
      );
      // JSON-RPC application errors (including bad tool arguments) do not invalidate a healthy session.
      if (!(error instanceof McpError) || error.code === ErrorCode.ConnectionClosed) {
        this.onConnectionFailure?.(error);
      }
      const record = this.repository.recordEvidence({
        sessionId,
        kind: "data_gap",
        source,
        title: `${prefixedToolName} data gap`,
        asOf: timestamp,
        summary: `Upstream tool ${prefixedToolName} failed: ${errorMessage}`,
        rawPayload: {
          tool: prefixedToolName,
          upstreamTool: upstreamToolName,
          arguments: sanitize(args),
          error: errorMessage,
          asOf: timestamp,
        },
        createdAt: timestamp,
      });
      onEvidenceRecorded?.(record);
      const { truncated, previewText } = formatDataGapPreview(
        record,
        errorMessage,
        this.maxPreviewBytes,
      );
      return {
        evidenceId: record.evidenceId,
        record,
        isError: true,
        truncated,
        previewText,
      };
    }

    if (upstreamResult.isError) {
      assertRunActive();
      const errorSummary = extractErrorSummary(upstreamResult, prefixedToolName);
      const record = this.repository.recordEvidence({
        sessionId,
        kind: "data_gap",
        source,
        title: `${prefixedToolName} error`,
        asOf: timestamp,
        summary: `Upstream tool ${prefixedToolName} returned error: ${errorSummary}`,
        rawPayload: {
          tool: prefixedToolName,
          upstreamTool: upstreamToolName,
          arguments: sanitize(args),
          error: errorSummary,
          upstreamResult,
          asOf: timestamp,
        },
        createdAt: timestamp,
      });
      onEvidenceRecorded?.(record);
      const { truncated, previewText } = formatDataGapPreview(
        record,
        errorSummary,
        this.maxPreviewBytes,
      );
      return {
        evidenceId: record.evidenceId,
        record,
        isError: true,
        truncated,
        previewText,
      };
    }

    const rawPayload = sanitize(extractRawPayload(upstreamResult));
    assertRunActive();
    const record = this.repository.recordEvidence({
      sessionId,
      kind: "data",
      source,
      title: `${prefixedToolName} data`,
      asOf: timestamp,
      summary: `Fetched ${prefixedToolName} response (${Buffer.byteLength(JSON.stringify(rawPayload) ?? "null", "utf8")} bytes)`,
      rawPayload,
      createdAt: timestamp,
    });
    onEvidenceRecorded?.(record);

    const { truncated, previewText } = formatDataPreview(record, rawPayload, this.maxPreviewBytes);

    return {
      evidenceId: record.evidenceId,
      record,
      isError: false,
      truncated,
      previewText,
    };
  }

  /** Safely closes the upstream MCP client connection (idempotent). */
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.catalog = undefined;
    this.closing = this.client.close();
    return this.closing;
  }
}

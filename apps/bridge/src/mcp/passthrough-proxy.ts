import { type ChildProcess, spawn } from "node:child_process";
import type { EvidenceId, EvidenceRecord } from "@anchor/shared";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import {
  LONGPORT_TOOL_PREFIX,
  isLongportToolAllowed,
  longportMcpPreset,
} from "../config/mcp-presets.js";
import type { AnchorRepository } from "../db/repository.js";

export const MAX_PROXY_PREVIEW_BYTES = 12 * 1024;
export const DEFAULT_SHUTDOWN_GRACE_MS = 5000;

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
  maxPreviewBytes?: number | undefined;
  now?: (() => string) | undefined;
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
      child.once("close", () => {
        if (!this.closed) {
          this.closed = true;
          this.onclose?.();
        }
      });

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
      if (stdin.write(serialized)) {
        resolve();
      } else {
        stdin.once("drain", resolve);
        stdin.once("error", reject);
      }
    });
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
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

function adaptSdkClient(client: Client): UpstreamMcpClient {
  return {
    listTools: async () => {
      const response = await client.listTools();
      return { tools: response.tools as UpstreamMcpTool[] };
    },
    callTool: async (params) => {
      const response = await client.callTool({
        name: params.name,
        ...(params.arguments !== undefined ? { arguments: params.arguments } : {}),
      });
      return response as UpstreamToolCallResult;
    },
    close: () => client.close(),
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
  private readonly maxPreviewBytes: number;
  private readonly now: () => string;
  private closed = false;

  constructor(options: PassthroughMcpProxyOptions) {
    this.repository = options.repository;
    this.client = options.client;
    this.prefix = options.prefix ?? LONGPORT_TOOL_PREFIX;
    this.isToolAllowed = options.isToolAllowed ?? isLongportToolAllowed;
    this.sourceNamespace = options.sourceNamespace ?? "longport";
    this.maxPreviewBytes = options.maxPreviewBytes ?? MAX_PROXY_PREVIEW_BYTES;
    this.now = options.now ?? (() => new Date().toISOString());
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
      ...(options.onStderr !== undefined ? { onStderr: options.onStderr } : {}),
    });

    const client = new Client(
      options.clientInfo ?? { name: "anchor-bridge-passthrough", version: "0.1.0" },
    );

    try {
      await client.connect(transport);
    } catch (error) {
      await transport.close().catch(() => undefined);
      throw error;
    }

    return new PassthroughMcpProxy({
      repository: options.repository,
      client: adaptSdkClient(client),
      prefix: options.prefix,
      isToolAllowed: options.isToolAllowed,
      sourceNamespace: options.sourceNamespace,
      maxPreviewBytes: options.maxPreviewBytes,
      now: options.now,
    });
  }

  /**
   * Lists upstream tools physically filtered through the read-only allowlist and prefixed
   * with `this.prefix` (default: `longport_`).
   */
  async listAllowedTools(): Promise<UpstreamMcpTool[]> {
    const response = await this.client.listTools();
    return response.tools
      .filter((tool) => this.isToolAllowed(tool.name))
      .map((tool) => ({
        ...tool,
        name: `${this.prefix}${tool.name}`,
      }));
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
  ): Promise<ProxyToolCallResult> {
    if (!prefixedToolName.startsWith(this.prefix)) {
      throw new ToolNotAllowedError(prefixedToolName);
    }

    const upstreamToolName = prefixedToolName.slice(this.prefix.length);
    if (!this.isToolAllowed(upstreamToolName)) {
      throw new ToolNotAllowedError(prefixedToolName);
    }

    const timestamp = this.now();
    const source = `${this.sourceNamespace}:${upstreamToolName}`;

    let upstreamResult: UpstreamToolCallResult;
    try {
      upstreamResult = await this.client.callTool({
        name: upstreamToolName,
        arguments: args,
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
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
          arguments: args,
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
          arguments: args,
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

    const rawPayload = extractRawPayload(upstreamResult);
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
  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    await this.client.close();
  }
}

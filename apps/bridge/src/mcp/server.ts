import { randomBytes, randomUUID } from "node:crypto";
import {
  type Server as HttpServer,
  type IncomingMessage,
  type ServerResponse,
  createServer,
} from "node:http";
import type { AddressInfo } from "node:net";
import type { EvidenceRecord, NormalizedErrorCode, SpecialistRole } from "@anchor/shared";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { SPECIALIST_ROLES, isSpecialistRole } from "../agents/specialists.js";
import type { AnchorRepository } from "../db/repository.js";
import { SkillNotFoundError, listSkillCatalog, loadCatalogSkill } from "../skills/loader.js";
import {
  QUANT_TOOL_DEFINITIONS,
  type QuantToolExecutionResult,
  type QuantToolName,
  executeQuantTool,
  isQuantToolName,
} from "./compute-tools.js";
import { type PassthroughMcpProxy, ToolNotAllowedError } from "./passthrough-proxy.js";
import {
  DataSourceError,
  type SecCompanyFactsResult,
  type SecFilingsOptions,
  type SecFilingsResult,
  type SecRequestOptions,
  fetchSecCompanyFacts,
  fetchSecFilings,
} from "./providers/sec-edgar.js";
import {
  type YahooPriceHistoryOptions,
  type YahooPriceHistoryResult,
  type YahooPriceInterval,
  type YahooPriceRange,
  type YahooProviderOptions,
  type YahooQuoteResult,
  fetchYahooPriceHistory,
  fetchYahooQuote,
} from "./providers/yahoo.js";
import {
  ID as EVIDENCE_ID_RE,
  ReferenceResolutionError,
  createRepositoryReferenceSource,
  resolveEvidencePath,
} from "./references.js";

export const MAX_MCP_PREVIEW_BYTES = 12 * 1024;
export const DEFAULT_MAX_TOOL_CALLS = 30;
const MAX_REQUEST_BODY_BYTES = 4 * 1024 * 1024;
const MAX_RUN_AGENT_BRIEF_CHARS = 4000;
const MAX_RUN_AGENT_EVIDENCE_IDS = 8;

const YAHOO_RANGES = new Set<YahooPriceRange>([
  "5d",
  "1mo",
  "3mo",
  "6mo",
  "1y",
  "2y",
  "5y",
  "10y",
  "ytd",
  "max",
]);

const YAHOO_INTERVALS = new Set<YahooPriceInterval>(["1d", "5d", "1wk", "1mo", "3mo"]);

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties?: Record<string, object>;
    required?: string[];
  };
}

export interface McpToolCalledEvent {
  runId: string;
  sessionId: string;
  turnId?: string | undefined;
  toolName: string;
  callCount: number;
  callId: string;
  status: "started" | "succeeded" | "failed";
  durationMs?: number | undefined;
  evidenceId?: string | undefined;
  error?: string | undefined;
}

export interface McpDataSourceErrorEvent {
  runId: string;
  sessionId: string;
  turnId?: string | undefined;
  toolName: string;
  evidenceId: string;
  errorCode: NormalizedErrorCode;
  message: string;
  guidance: string;
}

export interface RunAgentRequest {
  runId: string;
  sessionId: string;
  turnId?: string | undefined;
  agent: SpecialistRole;
  brief: string;
  task: string;
  evidenceIds: string[];
}

export interface RunAgentResult {
  evidenceId: string;
  agent: SpecialistRole;
  label: string;
  report: string;
  summary?: string | undefined;
  durationMs?: number | undefined;
}

export type RunAgentHandler = (request: RunAgentRequest) => Promise<RunAgentResult>;

export interface BuiltinDataProviders {
  yahooQuote?: (ticker: string, options?: YahooProviderOptions) => Promise<unknown>;
  yahooPriceHistory?: (ticker: string, options?: YahooPriceHistoryOptions) => Promise<unknown>;
  secCompanyFacts?: (tickerOrCik: string, options?: SecRequestOptions) => Promise<unknown>;
  secFilings?: (tickerOrCik: string, options?: SecFilingsOptions) => Promise<unknown>;
}

export interface AnchorMcpHttpServerOptions {
  repository: Pick<AnchorRepository, "recordEvidence" | "getEvidence" | "listEvidence">;
  expectedPort?: number | undefined;
  maxPreviewBytes?: number | undefined;
  maxToolCalls?: number | undefined;
  skillsDir?: string | undefined;
  yahooProviderOptions?: YahooProviderOptions | undefined;
  secRequestOptions?: SecRequestOptions | undefined;
  getSecUserAgent?: (() => string | null | undefined) | undefined;
  providers?: BuiltinDataProviders | undefined;
  passthroughProxy?: PassthroughMcpProxy | undefined;
  passthroughProxies?: readonly PassthroughMcpProxy[] | undefined;
  onEvidenceRecorded?: ((record: EvidenceRecord) => void) | undefined;
  onToolCalled?: ((event: McpToolCalledEvent) => void) | undefined;
  onDataSourceError?: ((event: McpDataSourceErrorEvent) => void) | undefined;
  onRunAgent?: RunAgentHandler | undefined;
  now?: (() => string) | undefined;
}

export interface RegisterRunOptions {
  catalogOnly?: boolean;
  maxToolCalls?: number | undefined;
  allowDelegation?: boolean | undefined;
  turnId?: string | undefined;
}

interface RunContext {
  catalogOnly: boolean;
  runId: string;
  sessionId: string;
  turnId?: string | undefined;
  allowDelegation: boolean;
  toolsListed: boolean;
  toolCallCount: number;
  maxToolCalls: number;
}

interface ToolCallTextResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean | undefined;
}

interface InternalToolExecution {
  result: ToolCallTextResult;
  evidenceId?: string | undefined;
  failed: boolean;
  errorMessage?: string | undefined;
}

const BUILTIN_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "yahoo_quote",
    description:
      "Fetch latest market quote from Yahoo Finance. Automatically persisted to the session evidence ledger as ev_<8hex>.",
    inputSchema: {
      type: "object",
      properties: {
        ticker: { type: "string", description: "Stock ticker symbol (e.g. AAPL, MSFT, 0700.HK)." },
      },
      required: ["ticker"],
    },
  },
  {
    name: "yahoo_price_history",
    description:
      "Fetch historical OHLCV price series from Yahoo Finance (dates and closes aligned for quant_* tools). Automatically persisted as ev_<8hex>.",
    inputSchema: {
      type: "object",
      properties: {
        ticker: { type: "string", description: "Stock ticker symbol (e.g. AAPL)." },
        range: {
          type: "string",
          enum: ["5d", "1mo", "3mo", "6mo", "1y", "2y", "5y", "10y", "ytd", "max"],
        },
        interval: {
          type: "string",
          enum: ["1d", "5d", "1wk", "1mo", "3mo"],
        },
      },
      required: ["ticker"],
    },
  },
  {
    name: "sec_company_facts",
    description:
      "Fetch structured SEC EDGAR XBRL company facts (revenue, net income, operating cash flow, capex, debt, cash) with SEC source URLs. Automatically persisted as ev_<8hex>.",
    inputSchema: {
      type: "object",
      properties: {
        tickerOrCik: {
          type: "string",
          description: "US stock ticker (e.g. AAPL) or 10-digit CIK.",
        },
        ticker: { type: "string", description: "Alias for tickerOrCik." },
        cik: { type: "string", description: "Alias for tickerOrCik." },
      },
    },
  },
  {
    name: "sec_filings",
    description:
      "Fetch recent SEC EDGAR filings (10-K, 10-Q, 8-K) with direct archive URLs. Automatically persisted as ev_<8hex>.",
    inputSchema: {
      type: "object",
      properties: {
        tickerOrCik: {
          type: "string",
          description: "US stock ticker (e.g. AAPL) or 10-digit CIK.",
        },
        ticker: { type: "string", description: "Alias for tickerOrCik." },
        cik: { type: "string", description: "Alias for tickerOrCik." },
        forms: { type: "array", items: { type: "string" } },
        limit: { type: "number" },
      },
    },
  },
  ...QUANT_TOOL_DEFINITIONS,
  {
    name: "use_skill",
    description:
      "Load the full SOP instructions for a built-in financial research skill on demand (does not write to the evidence ledger).",
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description:
            "Skill ID (e.g. full-analysis, dcf-valuation, risk-assessment, technical-analysis).",
        },
        skillId: {
          type: "string",
          description: "Alias for name.",
        },
      },
    },
  },
  {
    name: "get_evidence",
    description:
      "Read a persisted evidence record or slice a specific nested field/range by path (e.g. facts.us_gaap.Revenues or closes[-60:]).",
    inputSchema: {
      type: "object",
      properties: {
        evidenceId: { type: "string", description: "Evidence ID matching ev_<8hex>." },
        path: { type: "string", description: "Optional dot/index/slice path into rawPayload." },
      },
      required: ["evidenceId"],
    },
  },
  {
    name: "list_evidence",
    description:
      "List metadata for all evidence records persisted in the current research session.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
];

const RUN_AGENT_TOOL_DEFINITION: McpToolDefinition = {
  name: "run_agent",
  description:
    "Delegate a focused research sub-task to an isolated specialist agent (equity, macro, quant, risk) sharing the session evidence ledger. Returns the specialist's agent_report ev_<8hex> handle and report.",
  inputSchema: {
    type: "object",
    properties: {
      agent: {
        type: "string",
        enum: [...SPECIALIST_ROLES],
        description: "Specialist role to invoke: equity, macro, quant, or risk.",
      },
      brief: {
        type: "string",
        description: "Focused research brief/task for the specialist (<= 4000 chars).",
      },
      task: {
        type: "string",
        description: "Alias for brief.",
      },
      evidence: {
        type: "array",
        items: { type: "string" },
        description: "Optional list of up to 8 existing ev_<8hex> handles to attach.",
      },
      evidenceIds: {
        type: "array",
        items: { type: "string" },
        description: "Alias for evidence.",
      },
    },
    required: ["agent"],
  },
};

const BUILTIN_TOOL_NAMES = new Set([
  ...BUILTIN_TOOLS.map((tool) => tool.name),
  RUN_AGENT_TOOL_DEFINITION.name,
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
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

function formatBoundedEnvelope(
  envelope: Record<string, unknown>,
  rawPayload: unknown,
  evidenceId: string,
  maxPreviewBytes: number,
  extraMeta?: Record<string, unknown>,
): { truncated: boolean; text: string } {
  const full = { ...envelope, truncated: false, data: rawPayload };
  const serialized = JSON.stringify(full);
  const totalBytes = Buffer.byteLength(serialized, "utf8");
  if (totalBytes <= maxPreviewBytes) {
    return { truncated: false, text: serialized };
  }

  const hint = `Output truncated to <= ${maxPreviewBytes} bytes (${totalBytes} bytes total). Use get_evidence("${evidenceId}", path) to inspect specific fields or slices.`;
  const base = {
    ...envelope,
    ...(extraMeta ?? {}),
    truncated: true,
    totalBytes,
    hint,
    preview: "",
  };

  if (Buffer.byteLength(JSON.stringify(base), "utf8") > maxPreviewBytes) {
    const minimal = JSON.stringify({
      evidenceId,
      truncated: true,
      hint: `Use get_evidence("${evidenceId}", path)`,
    });
    return { truncated: true, text: sliceUtf8ToMaxBytes(minimal, maxPreviewBytes) };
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
    text: JSON.stringify({ ...base, preview: trimSafeSlice(rawText, lo) }),
  };
}

function textResult(payload: unknown, isError = false): ToolCallTextResult {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload);
  return isError
    ? { content: [{ type: "text", text }], isError: true }
    : { content: [{ type: "text", text }] };
}

function parseStringArray(value: unknown, fieldName: string): string[] | { error: string } {
  if (!Array.isArray(value) || value.length === 0) {
    return { error: `"${fieldName}" must be a non-empty array of strings` };
  }
  const out: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (typeof item !== "string" || item.trim().length === 0) {
      return { error: `"${fieldName}[${i}]" must be a non-empty string` };
    }
    out.push(item);
  }
  return out;
}

function extractPayloadFieldString(payload: unknown, key: string): string | null {
  if (!isPlainRecord(payload)) return null;
  const val = payload[key];
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(payload, "utf8"),
  });
  res.end(payload);
}

async function readBodyUtf8(
  req: IncomingMessage,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; status: number; message: string }> {
  return await new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    req.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      total += buf.length;
      if (total > maxBytes) {
        settled = true;
        resolve({ ok: false, status: 413, message: `Request body exceeds ${maxBytes} bytes` });
        return;
      }
      chunks.push(buf);
    });

    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve({ ok: true, text: Buffer.concat(chunks).toString("utf8") });
    });

    req.on("error", (error) => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, status: 400, message: error.message });
    });
  });
}

/**
 * Run-scoped local Streamable HTTP MCP Server for Anchor Bridge.
 *
 * Security invariants enforced:
 * - Binds strictly to `127.0.0.1` when running standalone.
 * - Requires `Host: 127.0.0.1:<port>` on `/mcp/:runId` (DNS Rebinding protection).
 * - Rejects ANY request carrying an `Origin` header on `/mcp/:runId` with HTTP 403.
 * - Maps 128-bit random hex `runId` -> `sessionId` in memory; unknown `runId` returns 404.
 * - Handles `agy acp` discovery probes (`GET /.well-known/oauth-protected-resource*` -> 404,
 *   `server/discover` -> `{}`, `notifications/*` -> 202).
 * - Uses `@modelcontextprotocol/sdk` low-level `Server` API (`ListToolsRequestSchema` /
 *   `CallToolRequestSchema`) so `resolveReferences` runs BEFORE argument validation.
 */
export class AnchorMcpHttpServer {
  private readonly options: AnchorMcpHttpServerOptions;
  private readonly maxPreviewBytes: number;
  private readonly defaultMaxToolCalls: number;
  private readonly now: () => string;
  private readonly runs = new Map<string, RunContext>();
  private readonly proxies: PassthroughMcpProxy[];
  private onRunAgentHandler: RunAgentHandler | undefined;
  private httpServer: HttpServer | undefined;
  private boundPort: number | undefined;

  constructor(options: AnchorMcpHttpServerOptions) {
    this.options = options;
    this.maxPreviewBytes = options.maxPreviewBytes ?? MAX_MCP_PREVIEW_BYTES;
    this.defaultMaxToolCalls = options.maxToolCalls ?? DEFAULT_MAX_TOOL_CALLS;
    this.now = options.now ?? (() => new Date().toISOString());
    this.onRunAgentHandler = options.onRunAgent;
    this.proxies = [
      ...(options.passthroughProxy ? [options.passthroughProxy] : []),
      ...(options.passthroughProxies ?? []),
    ];
  }

  /** Binds or replaces the specialist delegation handler (`run_agent`) after construction. */
  setOnRunAgent(handler: RunAgentHandler | undefined): void {
    this.onRunAgentHandler = handler;
  }

  /** Registers a research session with a cryptographically random 128-bit hex `runId`. */
  registerRun(sessionId: string, options?: RegisterRunOptions): string {
    const runId = randomBytes(16).toString("hex");
    this.runs.set(runId, {
      runId,
      sessionId,
      ...(options?.turnId !== undefined ? { turnId: options.turnId } : {}),
      catalogOnly: options?.catalogOnly ?? false,
      allowDelegation: options?.allowDelegation ?? true,
      toolsListed: false,
      toolCallCount: 0,
      maxToolCalls: options?.maxToolCalls ?? this.defaultMaxToolCalls,
    });
    return runId;
  }

  /** Unregisters a `runId`, invalidating its `/mcp/:runId` capability URL immediately. */
  unregisterRun(runId: string): boolean {
    return this.runs.delete(runId);
  }

  /** Returns the `sessionId` associated with an active `runId`, if registered. */
  getSessionIdForRun(runId: string): string | undefined {
    return this.runs.get(runId)?.sessionId;
  }

  /** Returns the number of `tools/call` invocations recorded for a `runId`. */
  getToolCallCount(runId: string): number {
    return this.runs.get(runId)?.toolCallCount ?? 0;
  }

  /** Confirms the run-specific tool catalogue was actually requested. */
  hasListedTools(runId: string): boolean {
    return this.runs.get(runId)?.toolsListed === true;
  }

  /** Returns the full local endpoint URL for a `runId` when listening standalone. */
  getEndpointUrl(runId: string): string {
    const port = this.boundPort ?? this.options.expectedPort;
    if (port === undefined) {
      throw new Error("AnchorMcpHttpServer is not listening and expectedPort is not configured");
    }
    return `http://127.0.0.1:${port}/mcp/${runId}`;
  }

  /** Starts a standalone HTTP server bound strictly to `127.0.0.1`. */
  async listen(port = 0): Promise<{ host: "127.0.0.1"; port: number; baseUrl: string }> {
    if (this.httpServer) {
      const activePort = this.boundPort as number;
      return {
        host: "127.0.0.1",
        port: activePort,
        baseUrl: `http://127.0.0.1:${activePort}`,
      };
    }

    const server = createServer((req, res) => {
      void this.handleHttpRequest(req, res).then((handled) => {
        if (!handled && !res.writableEnded) {
          sendJson(res, 404, { error: "Not found" });
        }
      });
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });

    const address = server.address() as AddressInfo;
    this.httpServer = server;
    this.boundPort = address.port;
    return {
      host: "127.0.0.1",
      port: address.port,
      baseUrl: `http://127.0.0.1:${address.port}`,
    };
  }

  /** Stops the standalone HTTP server (if started via `listen`). */
  async close(): Promise<void> {
    const server = this.httpServer;
    this.httpServer = undefined;
    this.boundPort = undefined;
    if (!server) return;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }

  /**
   * Handles MCP and `.well-known` probe HTTP requests.
   * Returns `true` if the request matched an MCP route and was handled, or `false` if the
   * caller (e.g. `http-ws-server.ts`) should continue routing to REST/WebSocket/static handlers.
   */
  async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const rawUrl = req.url ?? "/";
    let pathname: string;
    try {
      pathname = new URL(rawUrl, "http://127.0.0.1").pathname;
    } catch {
      return false;
    }

    // agy acp OAuth discovery probe compatibility
    if (pathname.startsWith("/.well-known/oauth-protected-resource")) {
      sendJson(res, 404, { error: "Not found" });
      return true;
    }

    const match = /^\/mcp\/([^/]+)$/.exec(pathname);
    if (!match) {
      return false;
    }

    // Security invariant: validate Host === 127.0.0.1:<port> (prevent DNS Rebinding)
    const expectedPort = this.boundPort ?? this.options.expectedPort ?? req.socket?.localPort;
    const hostHeader = req.headers.host;
    const validHost =
      expectedPort !== undefined && expectedPort > 0
        ? hostHeader === `127.0.0.1:${expectedPort}`
        : typeof hostHeader === "string" && /^127\.0\.0\.1:\d+$/.test(hostHeader);

    if (!validHost) {
      sendJson(res, 403, { error: "Forbidden: invalid Host header" });
      return true;
    }

    // Security invariant: reject ANY request carrying an Origin header
    if (req.headers.origin !== undefined) {
      sendJson(res, 403, { error: "Forbidden: Origin header is not allowed on MCP endpoint" });
      return true;
    }

    const runId = match[1] as string;
    const run = this.runs.get(runId);
    if (!run) {
      sendJson(res, 404, { error: "Unknown or expired MCP run endpoint" });
      return true;
    }

    if (req.method === "DELETE") {
      res.writeHead(204);
      res.end();
      return true;
    }

    if (req.method !== "POST") {
      res.writeHead(405, { Allow: "POST, DELETE", "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Method not allowed" }));
      return true;
    }

    const bodyResult = await readBodyUtf8(req, MAX_REQUEST_BODY_BYTES);
    if (!bodyResult.ok) {
      sendJson(res, bodyResult.status, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32000, message: bodyResult.message },
      });
      return true;
    }

    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(bodyResult.text);
    } catch {
      sendJson(res, 400, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error: Invalid JSON" },
      });
      return true;
    }

    // Handle agy acp handshake probes & MCP notifications directly
    if (isPlainRecord(parsedBody) && typeof parsedBody.method === "string") {
      if (parsedBody.method === "server/discover") {
        sendJson(res, 200, {
          jsonrpc: "2.0",
          id: parsedBody.id ?? null,
          result: {},
        });
        return true;
      }

      if (
        parsedBody.method === "notifications/initialized" ||
        parsedBody.method === "notifications/roots/list_changed" ||
        (parsedBody.method.startsWith("notifications/") && !Object.hasOwn(parsedBody, "id"))
      ) {
        res.writeHead(202);
        res.end();
        return true;
      }
    }

    // Normalize Accept/Content-Type so StreamableHTTPServerTransport serves JSON responses
    // cleanly for both full Streamable HTTP clients and thin JSON-RPC clients (stdio-shim).
    const acceptHeader = req.headers.accept;
    if (
      !acceptHeader ||
      !acceptHeader.includes("application/json") ||
      !acceptHeader.includes("text/event-stream")
    ) {
      req.headers.accept = "application/json, text/event-stream";
    }
    const contentType = req.headers["content-type"];
    if (!contentType || !contentType.toLowerCase().includes("application/json")) {
      req.headers["content-type"] = "application/json";
    }

    const mcpServer = this.createMcpServerForRun(run);
    const transport = new StreamableHTTPServerTransport({
      enableJsonResponse: true,
    });

    try {
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, parsedBody);
    } catch (error) {
      if (!res.headersSent) {
        sendJson(res, 500, {
          jsonrpc: "2.0",
          id: isPlainRecord(parsedBody) ? (parsedBody.id ?? null) : null,
          error: {
            code: -32603,
            message: error instanceof Error ? error.message : String(error),
          },
        });
      }
    } finally {
      await transport.close().catch(() => undefined);
      await mcpServer.close().catch(() => undefined);
    }

    return true;
  }

  private createMcpServerForRun(run: RunContext): Server {
    const server = new Server(
      { name: "anchor-mcp", version: "0.1.0" },
      { capabilities: { tools: {} } },
    );

    server.setRequestHandler(ListToolsRequestSchema, async () => {
      if (run.catalogOnly) {
        run.toolsListed = true;
        return { tools: [] };
      }
      const tools: Array<Record<string, unknown>> = BUILTIN_TOOLS.map((tool) => ({ ...tool }));
      if (run.allowDelegation) {
        tools.push({ ...RUN_AGENT_TOOL_DEFINITION });
      }
      for (const proxy of this.proxies) {
        const upstreamTools = await proxy.listAllowedTools();
        for (const upstreamTool of upstreamTools) {
          tools.push({ ...upstreamTool });
        }
      }
      run.toolsListed = true;
      return { tools };
    });

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      if (run.catalogOnly) return textResult({ error: "Catalog probe forbids tools/call" }, true);
      const toolName = request.params.name;
      // Independent of the secret MCP run URL and the quota counter (including rejected attempts).
      const callId = randomUUID();
      const rawArgs = isPlainRecord(request.params.arguments) ? request.params.arguments : {};

      if (run.toolCallCount >= run.maxToolCalls) {
        const limitMessage = `Tool call limit exceeded (${run.maxToolCalls} calls max per run).`;
        this.options.onToolCalled?.({
          runId: run.runId,
          sessionId: run.sessionId,
          ...(run.turnId !== undefined ? { turnId: run.turnId } : {}),
          toolName,
          callCount: run.toolCallCount,
          callId,
          status: "failed",
          error: limitMessage,
        });
        return textResult(
          {
            errorCode: "LOCAL_RUNTIME_ERROR",
            error: limitMessage,
          },
          true,
        );
      }

      run.toolCallCount += 1;
      const callCount = run.toolCallCount;
      const startedAt = Date.now();
      this.options.onToolCalled?.({
        runId: run.runId,
        sessionId: run.sessionId,
        ...(run.turnId !== undefined ? { turnId: run.turnId } : {}),
        toolName,
        callCount,
        callId,
        status: "started",
      });

      const execution = await this.dispatchToolCall(run, toolName, rawArgs);
      const durationMs = Math.max(0, Date.now() - startedAt);
      this.options.onToolCalled?.({
        runId: run.runId,
        sessionId: run.sessionId,
        ...(run.turnId !== undefined ? { turnId: run.turnId } : {}),
        toolName,
        callCount,
        callId,
        status: execution.failed ? "failed" : "succeeded",
        durationMs,
        ...(execution.evidenceId !== undefined ? { evidenceId: execution.evidenceId } : {}),
        ...(execution.errorMessage !== undefined ? { error: execution.errorMessage } : {}),
      });

      return execution.result;
    });

    return server;
  }

  private async dispatchToolCall(
    run: RunContext,
    toolName: string,
    rawArgs: Record<string, unknown>,
  ): Promise<InternalToolExecution> {
    if (isQuantToolName(toolName)) {
      return await this.handleQuantTool(run, toolName, rawArgs);
    }

    switch (toolName) {
      case "yahoo_quote":
        return await this.handleYahooQuote(run, rawArgs);
      case "yahoo_price_history":
        return await this.handleYahooPriceHistory(run, rawArgs);
      case "sec_company_facts":
        return await this.handleSecCompanyFacts(run, rawArgs);
      case "sec_filings":
        return await this.handleSecFilings(run, rawArgs);
      case "use_skill":
        return this.handleUseSkill(rawArgs);
      case "run_agent":
        return await this.handleRunAgent(run, rawArgs);
      case "get_evidence":
        return this.handleGetEvidence(run, rawArgs);
      case "list_evidence":
        return this.handleListEvidence(run);
      default:
        return await this.handlePassthroughOrUnknown(run, toolName, rawArgs);
    }
  }

  private recordAndFormatDataTool(
    run: RunContext,
    toolName: string,
    source: string,
    title: string,
    payload: unknown,
    fallbackUrl?: string | null,
  ): InternalToolExecution {
    const asOf = extractPayloadFieldString(payload, "asOf") ?? this.now();
    const url = extractPayloadFieldString(payload, "sourceUrl") ?? fallbackUrl ?? null;
    const byteLength = Buffer.byteLength(JSON.stringify(payload) ?? "null", "utf8");
    const record = this.options.repository.recordEvidence({
      sessionId: run.sessionId,
      kind: "data",
      source,
      title,
      url,
      asOf,
      summary: `Fetched ${toolName} data (${byteLength} bytes)`,
      rawPayload: payload,
      createdAt: this.now(),
    });
    this.options.onEvidenceRecorded?.(record);

    const { text } = formatBoundedEnvelope(
      {
        evidenceId: record.evidenceId,
        kind: record.kind,
        source: record.source,
        asOf: record.asOf,
        ...(record.url ? { url: record.url } : {}),
      },
      payload,
      record.evidenceId,
      this.maxPreviewBytes,
    );

    return {
      result: textResult(text, false),
      evidenceId: record.evidenceId,
      failed: false,
    };
  }

  private recordDataGap(
    run: RunContext,
    toolName: string,
    source: string,
    args: Record<string, unknown>,
    error: unknown,
  ): InternalToolExecution {
    const timestamp = this.now();
    const isDataSourceErr = error instanceof DataSourceError;
    const message = error instanceof Error ? error.message : String(error);
    const guidance = isDataSourceErr
      ? error.guidance
      : `数据源工具 ${toolName} 调用失败，请稍后重试或检查数据源配置。`;
    const status = isDataSourceErr ? error.status : undefined;

    const rawPayload = {
      tool: toolName,
      arguments: args,
      errorCode: "DATA_SOURCE_ERROR" as const,
      error: message,
      guidance,
      ...(status !== undefined ? { status } : {}),
      asOf: timestamp,
    };

    const record = this.options.repository.recordEvidence({
      sessionId: run.sessionId,
      kind: "data_gap",
      source,
      title: `${toolName} data gap`,
      asOf: timestamp,
      summary: `${toolName} failed: ${message}`,
      rawPayload,
      createdAt: timestamp,
    });
    this.options.onEvidenceRecorded?.(record);
    this.options.onDataSourceError?.({
      runId: run.runId,
      sessionId: run.sessionId,
      ...(run.turnId !== undefined ? { turnId: run.turnId } : {}),
      toolName,
      evidenceId: record.evidenceId,
      errorCode: "DATA_SOURCE_ERROR",
      message,
      guidance,
    });

    const { text } = formatBoundedEnvelope(
      {
        evidenceId: record.evidenceId,
        kind: "data_gap",
        errorCode: "DATA_SOURCE_ERROR",
        source: record.source,
        asOf: record.asOf,
        error: message,
        guidance,
      },
      rawPayload,
      record.evidenceId,
      this.maxPreviewBytes,
    );

    return {
      result: textResult(text, true),
      evidenceId: record.evidenceId,
      failed: true,
      errorMessage: message,
    };
  }

  private async handleYahooQuote(
    run: RunContext,
    rawArgs: Record<string, unknown>,
  ): Promise<InternalToolExecution> {
    const ticker = typeof rawArgs.ticker === "string" ? rawArgs.ticker.trim() : "";
    if (!ticker) {
      return {
        result: textResult({ error: 'yahoo_quote requires a non-empty "ticker" string.' }, true),
        failed: true,
        errorMessage: "Missing ticker",
      };
    }

    try {
      const fn =
        this.options.providers?.yahooQuote ??
        ((t: string, opts?: YahooProviderOptions): Promise<YahooQuoteResult> =>
          fetchYahooQuote(t, opts));
      const payload = await fn(ticker, this.options.yahooProviderOptions);
      return this.recordAndFormatDataTool(
        run,
        "yahoo_quote",
        "yahoo:quote",
        `Yahoo Finance Quote: ${ticker.toUpperCase()}`,
        payload,
      );
    } catch (error) {
      return this.recordDataGap(run, "yahoo_quote", "yahoo:quote", rawArgs, error);
    }
  }

  private async handleYahooPriceHistory(
    run: RunContext,
    rawArgs: Record<string, unknown>,
  ): Promise<InternalToolExecution> {
    const ticker = typeof rawArgs.ticker === "string" ? rawArgs.ticker.trim() : "";
    if (!ticker) {
      return {
        result: textResult(
          { error: 'yahoo_price_history requires a non-empty "ticker" string.' },
          true,
        ),
        failed: true,
        errorMessage: "Missing ticker",
      };
    }

    let range: YahooPriceRange | undefined;
    if (rawArgs.range !== undefined) {
      if (
        typeof rawArgs.range !== "string" ||
        !YAHOO_RANGES.has(rawArgs.range as YahooPriceRange)
      ) {
        return {
          result: textResult({ error: `Invalid range "${String(rawArgs.range)}"` }, true),
          failed: true,
          errorMessage: "Invalid range",
        };
      }
      range = rawArgs.range as YahooPriceRange;
    }

    let interval: YahooPriceInterval | undefined;
    if (rawArgs.interval !== undefined) {
      if (
        typeof rawArgs.interval !== "string" ||
        !YAHOO_INTERVALS.has(rawArgs.interval as YahooPriceInterval)
      ) {
        return {
          result: textResult({ error: `Invalid interval "${String(rawArgs.interval)}"` }, true),
          failed: true,
          errorMessage: "Invalid interval",
        };
      }
      interval = rawArgs.interval as YahooPriceInterval;
    }

    try {
      const fn =
        this.options.providers?.yahooPriceHistory ??
        ((t: string, opts?: YahooPriceHistoryOptions): Promise<YahooPriceHistoryResult> =>
          fetchYahooPriceHistory(t, opts));
      const payload = await fn(ticker, {
        ...this.options.yahooProviderOptions,
        ...(range !== undefined ? { range } : {}),
        ...(interval !== undefined ? { interval } : {}),
      });
      return this.recordAndFormatDataTool(
        run,
        "yahoo_price_history",
        "yahoo:price_history",
        `Yahoo Finance Price History: ${ticker.toUpperCase()}`,
        payload,
      );
    } catch (error) {
      return this.recordDataGap(run, "yahoo_price_history", "yahoo:price_history", rawArgs, error);
    }
  }

  private resolveSecTarget(rawArgs: Record<string, unknown>): string {
    const candidate = rawArgs.tickerOrCik ?? rawArgs.ticker ?? rawArgs.cik;
    return typeof candidate === "string" ? candidate.trim() : "";
  }

  private buildSecOptions(): SecRequestOptions {
    const dynamicUa = this.options.getSecUserAgent?.();
    return {
      ...this.options.secRequestOptions,
      ...(dynamicUa !== undefined ? { userAgent: dynamicUa } : {}),
    };
  }

  private async handleSecCompanyFacts(
    run: RunContext,
    rawArgs: Record<string, unknown>,
  ): Promise<InternalToolExecution> {
    const target = this.resolveSecTarget(rawArgs);
    if (!target) {
      return {
        result: textResult(
          { error: 'sec_company_facts requires "tickerOrCik" (or "ticker"/"cik").' },
          true,
        ),
        failed: true,
        errorMessage: "Missing tickerOrCik",
      };
    }

    try {
      const fn =
        this.options.providers?.secCompanyFacts ??
        ((t: string, opts?: SecRequestOptions): Promise<SecCompanyFactsResult> =>
          fetchSecCompanyFacts(t, opts));
      const payload = await fn(target, this.buildSecOptions());
      return this.recordAndFormatDataTool(
        run,
        "sec_company_facts",
        "sec:company_facts",
        `SEC EDGAR Company Facts: ${target.toUpperCase()}`,
        payload,
      );
    } catch (error) {
      return this.recordDataGap(run, "sec_company_facts", "sec:company_facts", rawArgs, error);
    }
  }

  private async handleSecFilings(
    run: RunContext,
    rawArgs: Record<string, unknown>,
  ): Promise<InternalToolExecution> {
    const target = this.resolveSecTarget(rawArgs);
    if (!target) {
      return {
        result: textResult(
          { error: 'sec_filings requires "tickerOrCik" (or "ticker"/"cik").' },
          true,
        ),
        failed: true,
        errorMessage: "Missing tickerOrCik",
      };
    }

    let forms: string[] | undefined;
    if (rawArgs.forms !== undefined) {
      const parsedForms = parseStringArray(rawArgs.forms, "forms");
      if ("error" in parsedForms) {
        return {
          result: textResult({ error: parsedForms.error }, true),
          failed: true,
          errorMessage: parsedForms.error,
        };
      }
      forms = parsedForms;
    }

    let limit: number | undefined;
    if (rawArgs.limit !== undefined) {
      if (!isFiniteNumber(rawArgs.limit) || rawArgs.limit <= 0) {
        return {
          result: textResult({ error: '"limit" must be a positive number.' }, true),
          failed: true,
          errorMessage: "Invalid limit",
        };
      }
      limit = rawArgs.limit;
    }

    try {
      const fn =
        this.options.providers?.secFilings ??
        ((t: string, opts?: SecFilingsOptions): Promise<SecFilingsResult> =>
          fetchSecFilings(t, opts));
      const payload = await fn(target, {
        ...this.buildSecOptions(),
        ...(forms !== undefined ? { forms } : {}),
        ...(limit !== undefined ? { limit } : {}),
      });
      return this.recordAndFormatDataTool(
        run,
        "sec_filings",
        "sec:filings",
        `SEC EDGAR Filings: ${target.toUpperCase()}`,
        payload,
      );
    } catch (error) {
      return this.recordDataGap(run, "sec_filings", "sec:filings", rawArgs, error);
    }
  }

  private recordComputeResult(
    run: RunContext,
    source: string,
    title: string,
    computed: Record<string, unknown>,
    inputEvidenceIds: string[],
    riskPriceHistoryEvidenceId?: string,
  ): InternalToolExecution {
    const timestamp = this.now();
    const rawPayload = {
      ...computed,
      ...(inputEvidenceIds.length > 0 ? { inputEvidenceIds } : {}),
      ...(riskPriceHistoryEvidenceId ? { riskPriceHistoryEvidenceId } : {}),
    };

    const record = this.options.repository.recordEvidence({
      sessionId: run.sessionId,
      kind: "compute",
      source,
      title,
      asOf: timestamp,
      summary:
        inputEvidenceIds.length > 0
          ? `Computed ${title} from ${inputEvidenceIds.join(", ")}`
          : `Computed ${title}`,
      rawPayload,
      createdAt: timestamp,
    });
    this.options.onEvidenceRecorded?.(record);

    const { text } = formatBoundedEnvelope(
      {
        evidenceId: record.evidenceId,
        kind: record.kind,
        source: record.source,
        asOf: record.asOf,
        inputEvidenceIds,
      },
      computed,
      record.evidenceId,
      this.maxPreviewBytes,
    );

    return {
      result: textResult(text, false),
      evidenceId: record.evidenceId,
      failed: false,
    };
  }

  private async handleQuantTool(
    run: RunContext,
    toolName: QuantToolName,
    rawArgs: Record<string, unknown>,
  ): Promise<InternalToolExecution> {
    const source = createRepositoryReferenceSource(this.options.repository, run.sessionId);
    let execution: QuantToolExecutionResult;
    try {
      execution = await executeQuantTool(toolName, rawArgs, source);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        result: textResult({ error: message, code: "COMPUTE_ERROR" }, true),
        failed: true,
        errorMessage: message,
      };
    }

    if (!execution.ok) {
      return {
        result: textResult(
          {
            error: execution.error,
            code: execution.code,
            ...(execution.evidenceId !== undefined ? { evidenceId: execution.evidenceId } : {}),
            ...(execution.path !== undefined ? { path: execution.path } : {}),
          },
          true,
        ),
        failed: true,
        errorMessage: execution.error,
      };
    }

    return this.recordComputeResult(
      run,
      execution.source,
      execution.title,
      execution.computed,
      execution.inputEvidenceIds,
      execution.riskPriceHistoryEvidenceId,
    );
  }

  private handleUseSkill(rawArgs: Record<string, unknown>): InternalToolExecution {
    const rawId = rawArgs.name ?? rawArgs.skillId;
    const skillId = typeof rawId === "string" ? rawId.trim() : "";
    if (!skillId) {
      const availableSkills = listSkillCatalog(this.options.skillsDir).map((s) => s.id);
      return {
        result: textResult(
          {
            error: 'use_skill requires a non-empty "name" (or "skillId") string.',
            code: "INVALID_ARGUMENTS",
            availableSkills,
          },
          true,
        ),
        failed: true,
        errorMessage: "Missing skill name",
      };
    }

    try {
      const skill = loadCatalogSkill(skillId, this.options.skillsDir);
      return {
        result: textResult(
          {
            id: skill.id,
            name: skill.name,
            group: skill.group,
            description: skill.description,
            recommendedTools: skill.recommendedTools,
            body: skill.body,
          },
          false,
        ),
        failed: false,
      };
    } catch (error) {
      if (error instanceof SkillNotFoundError) {
        const availableSkills = listSkillCatalog(this.options.skillsDir).map((s) => s.id);
        return {
          result: textResult(
            {
              error: error.message,
              code: "SKILL_NOT_FOUND",
              skillId,
              availableSkills,
            },
            true,
          ),
          failed: true,
          errorMessage: error.message,
        };
      }
      const message = error instanceof Error ? error.message : String(error);
      return {
        result: textResult({ error: message, code: "SKILL_LOAD_ERROR" }, true),
        failed: true,
        errorMessage: message,
      };
    }
  }

  private async handleRunAgent(
    run: RunContext,
    rawArgs: Record<string, unknown>,
  ): Promise<InternalToolExecution> {
    if (!run.allowDelegation) {
      const message =
        "Specialist delegation (run_agent) is disabled for this run (Plan mode or specialist sub-session).";
      return {
        result: textResult({ error: message, code: "DELEGATION_DISABLED" }, true),
        failed: true,
        errorMessage: message,
      };
    }

    const rawAgent = typeof rawArgs.agent === "string" ? rawArgs.agent.trim() : "";
    if (!isSpecialistRole(rawAgent)) {
      const message = `Invalid specialist agent "${rawAgent}". Expected one of: ${SPECIALIST_ROLES.join(", ")}.`;
      return {
        result: textResult(
          {
            error: message,
            code: "INVALID_ARGUMENTS",
            allowedAgents: SPECIALIST_ROLES,
          },
          true,
        ),
        failed: true,
        errorMessage: message,
      };
    }

    const rawBrief = rawArgs.brief ?? rawArgs.task;
    const brief = typeof rawBrief === "string" ? rawBrief.trim() : "";
    if (brief.length === 0) {
      const message = 'run_agent requires a non-empty "brief" (or "task") string.';
      return {
        result: textResult({ error: message, code: "INVALID_ARGUMENTS" }, true),
        failed: true,
        errorMessage: message,
      };
    }
    if (brief.length > MAX_RUN_AGENT_BRIEF_CHARS) {
      const message = `run_agent "brief" exceeds maximum length of ${MAX_RUN_AGENT_BRIEF_CHARS} characters.`;
      return {
        result: textResult({ error: message, code: "INVALID_ARGUMENTS" }, true),
        failed: true,
        errorMessage: message,
      };
    }

    const rawEvidence = rawArgs.evidence ?? rawArgs.evidenceIds;
    const evidenceIds: string[] = [];
    if (rawEvidence !== undefined) {
      if (!Array.isArray(rawEvidence)) {
        const message =
          'run_agent "evidence" (or "evidenceIds") must be an array of ev_<8hex> IDs.';
        return {
          result: textResult({ error: message, code: "INVALID_ARGUMENTS" }, true),
          failed: true,
          errorMessage: message,
        };
      }
      if (rawEvidence.length > MAX_RUN_AGENT_EVIDENCE_IDS) {
        const message = `run_agent accepts at most ${MAX_RUN_AGENT_EVIDENCE_IDS} evidence IDs.`;
        return {
          result: textResult({ error: message, code: "INVALID_ARGUMENTS" }, true),
          failed: true,
          errorMessage: message,
        };
      }
      const seen = new Set<string>();
      for (let i = 0; i < rawEvidence.length; i++) {
        const item = rawEvidence[i];
        const trimmed = typeof item === "string" ? item.trim() : "";
        if (!EVIDENCE_ID_RE.test(trimmed)) {
          const message = `Invalid evidenceId at index ${i} ("${String(item)}"); expected ev_<8hex>.`;
          return {
            result: textResult({ error: message, code: "INVALID_EVIDENCE_ID" }, true),
            failed: true,
            errorMessage: message,
          };
        }
        if (!seen.has(trimmed)) {
          seen.add(trimmed);
          evidenceIds.push(trimmed);
        }
      }
    }

    const handler = this.onRunAgentHandler;
    if (!handler) {
      const message = "Specialist delegation handler (onRunAgent) is not configured.";
      return {
        result: textResult({ error: message, code: "DELEGATION_UNAVAILABLE" }, true),
        failed: true,
        errorMessage: message,
      };
    }

    try {
      const agentResult = await handler({
        runId: run.runId,
        sessionId: run.sessionId,
        ...(run.turnId !== undefined ? { turnId: run.turnId } : {}),
        agent: rawAgent,
        brief,
        task: brief,
        evidenceIds,
      });

      const { text } = formatBoundedEnvelope(
        {
          evidenceId: agentResult.evidenceId,
          kind: "agent_report",
          agent: agentResult.agent,
          label: agentResult.label,
          ...(agentResult.summary !== undefined ? { summary: agentResult.summary } : {}),
          ...(agentResult.durationMs !== undefined ? { durationMs: agentResult.durationMs } : {}),
        },
        agentResult.report,
        agentResult.evidenceId,
        this.maxPreviewBytes,
      );

      return {
        result: textResult(text, false),
        evidenceId: agentResult.evidenceId,
        failed: false,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        result: textResult({ error: message, code: "AGENT_EXECUTION_ERROR" }, true),
        failed: true,
        errorMessage: message,
      };
    }
  }

  private handleGetEvidence(
    run: RunContext,
    rawArgs: Record<string, unknown>,
  ): InternalToolExecution {
    const evidenceId = typeof rawArgs.evidenceId === "string" ? rawArgs.evidenceId.trim() : "";
    if (!EVIDENCE_ID_RE.test(evidenceId)) {
      return {
        result: textResult(
          {
            error: `Invalid evidenceId "${evidenceId}"; expected format ev_<8hex>.`,
            code: "INVALID_EVIDENCE_ID",
          },
          true,
        ),
        failed: true,
        errorMessage: "Invalid evidenceId",
      };
    }

    const path = rawArgs.path;
    if (path !== undefined && typeof path !== "string") {
      return {
        result: textResult(
          { error: 'Optional "path" argument must be a string.', code: "INVALID_PATH" },
          true,
        ),
        failed: true,
        errorMessage: "Invalid path type",
      };
    }

    const record = this.options.repository.getEvidence(run.sessionId, evidenceId);
    if (!record) {
      return {
        result: textResult(
          {
            error: `Evidence "${evidenceId}" was not found in the current session.`,
            code: "EVIDENCE_NOT_FOUND",
            evidenceId,
          },
          true,
        ),
        failed: true,
        errorMessage: `Evidence ${evidenceId} not found`,
      };
    }

    let sliced: unknown = record.rawPayload;
    if (path !== undefined && path.length > 0) {
      try {
        sliced = resolveEvidencePath(evidenceId, record.rawPayload, path);
      } catch (error) {
        if (error instanceof ReferenceResolutionError) {
          return {
            result: textResult(
              {
                error: error.message,
                code: error.code,
                evidenceId,
                path,
              },
              true,
            ),
            failed: true,
            errorMessage: error.message,
          };
        }
        const msg = error instanceof Error ? error.message : String(error);
        return {
          result: textResult({ error: msg }, true),
          failed: true,
          errorMessage: msg,
        };
      }
    }

    const { text } = formatBoundedEnvelope(
      {
        evidenceId: record.evidenceId,
        kind: record.kind,
        source: record.source,
        title: record.title,
        asOf: record.asOf,
        url: record.url ?? null,
        path: path ?? null,
      },
      sliced,
      record.evidenceId,
      this.maxPreviewBytes,
    );

    return {
      result: textResult(text, false),
      evidenceId: record.evidenceId,
      failed: false,
    };
  }

  private handleListEvidence(run: RunContext): InternalToolExecution {
    const records = this.options.repository.listEvidence(run.sessionId);
    const items = records.map((record) => ({
      evidenceId: record.evidenceId,
      kind: record.kind,
      source: record.source,
      title: record.title,
      asOf: record.asOf,
      url: record.url ?? null,
      summary: record.summary,
      createdAt: record.createdAt,
    }));
    return {
      result: textResult({ count: items.length, evidence: items }, false),
      failed: false,
    };
  }

  private async handlePassthroughOrUnknown(
    run: RunContext,
    toolName: string,
    rawArgs: Record<string, unknown>,
  ): Promise<InternalToolExecution> {
    if (BUILTIN_TOOL_NAMES.has(toolName) || this.proxies.length === 0) {
      return {
        result: textResult({ error: `Unknown tool "${toolName}".`, code: "UNKNOWN_TOOL" }, true),
        failed: true,
        errorMessage: `Unknown tool ${toolName}`,
      };
    }

    let lastNotAllowed: ToolNotAllowedError | undefined;
    for (const proxy of this.proxies) {
      try {
        const proxyResult = await proxy.callTool(
          run.sessionId,
          toolName,
          rawArgs,
          this.options.onEvidenceRecorded,
        );
        return {
          result: textResult(proxyResult.previewText, proxyResult.isError),
          evidenceId: proxyResult.evidenceId,
          failed: proxyResult.isError,
          ...(proxyResult.isError ? { errorMessage: proxyResult.record.summary } : {}),
        };
      } catch (error) {
        if (error instanceof ToolNotAllowedError) {
          lastNotAllowed = error;
          continue;
        }
        const message = error instanceof Error ? error.message : String(error);
        return {
          result: textResult({ error: message }, true),
          failed: true,
          errorMessage: message,
        };
      }
    }

    if (lastNotAllowed) {
      return {
        result: textResult(
          {
            error: lastNotAllowed.message,
            code: "TOOL_NOT_ALLOWED",
            toolName: lastNotAllowed.toolName,
          },
          true,
        ),
        failed: true,
        errorMessage: lastNotAllowed.message,
      };
    }

    return {
      result: textResult({ error: `Unknown tool "${toolName}".`, code: "UNKNOWN_TOOL" }, true),
      failed: true,
      errorMessage: `Unknown tool ${toolName}`,
    };
  }
}

import { randomBytes } from "node:crypto";
import {
  type Server as HttpServer,
  type IncomingMessage,
  type ServerResponse,
  createServer,
} from "node:http";
import type { AddressInfo } from "node:net";
import type { EvidenceRecord, NormalizedErrorCode } from "@anchor/shared";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { AnchorRepository } from "../db/repository.js";
import { type PriceSeries, relativeOf, riskOf } from "./compute/risk.js";
import { type Series, align, simpleReturns } from "./compute/series.js";
import { type DcfInputs, type WaccInputs, dcfOf, waccOf } from "./compute/valuation.js";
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
  resolveReferences,
} from "./references.js";

export const MAX_MCP_PREVIEW_BYTES = 12 * 1024;
export const DEFAULT_MAX_TOOL_CALLS = 30;
const MAX_REQUEST_BODY_BYTES = 4 * 1024 * 1024;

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
  toolName: string;
  callCount: number;
  status: "started" | "succeeded" | "failed";
  durationMs?: number | undefined;
  evidenceId?: string | undefined;
  error?: string | undefined;
}

export interface McpDataSourceErrorEvent {
  runId: string;
  sessionId: string;
  toolName: string;
  evidenceId: string;
  errorCode: NormalizedErrorCode;
  message: string;
  guidance: string;
}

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
  yahooProviderOptions?: YahooProviderOptions | undefined;
  secRequestOptions?: SecRequestOptions | undefined;
  getSecUserAgent?: (() => string | null | undefined) | undefined;
  providers?: BuiltinDataProviders | undefined;
  passthroughProxy?: PassthroughMcpProxy | undefined;
  passthroughProxies?: readonly PassthroughMcpProxy[] | undefined;
  onEvidenceRecorded?: ((record: EvidenceRecord) => void) | undefined;
  onToolCalled?: ((event: McpToolCalledEvent) => void) | undefined;
  onDataSourceError?: ((event: McpDataSourceErrorEvent) => void) | undefined;
  now?: (() => string) | undefined;
}

export interface RegisterRunOptions {
  maxToolCalls?: number | undefined;
}

interface RunContext {
  runId: string;
  sessionId: string;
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
  {
    name: "quant_dcf",
    description:
      'Deterministic DCF valuation (mode="dcf", default) or CAPM WACC (mode="wacc"). Any numeric input may be passed by reference as {"ref":"ev_<8hex>","path":"..."}. Persisted as compute evidence.',
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["dcf", "wacc"] },
        flows: { description: "Projected annual cash flows array or evidence reference." },
        base: { description: "Base cash flow number or evidence reference." },
        stages: { description: "Growth stages array [{ years, growth_pct }]." },
        terminal_growth_pct: { description: "Terminal growth rate in percent (e.g. 2.5)." },
        discount_pct: { description: "Discount rate / WACC in percent (e.g. 9)." },
        net_debt: { description: "Total debt minus cash." },
        shares: { description: "Diluted share count." },
        market_cap: { description: "Current market capitalization." },
        mid_year: { type: "boolean" },
        grid: { description: "Sensitivity grid { discount_pcts, growth_pcts }." },
        risk_free_pct: { description: "WACC: risk-free rate in percent." },
        beta: { description: "WACC: equity beta." },
        equity_risk_premium_pct: { description: "WACC: equity risk premium in percent." },
        cost_of_debt_pct: { description: "WACC: pre-tax cost of debt in percent." },
        tax_rate_pct: { description: "WACC: effective tax rate in percent." },
        equity_value: { description: "WACC: market value of equity." },
        debt_value: { description: "WACC: market value of debt." },
      },
    },
  },
  {
    name: "quant_risk",
    description:
      'Deterministic risk & return metrics (volatility, Sharpe, Sortino, Calmar, max drawdown, 1d VaR/ES) or benchmark-relative metrics (beta, alpha, tracking error). Supports {"ref":"ev_<8hex>","path":"..."} references. Persisted as compute evidence.',
    inputSchema: {
      type: "object",
      properties: {
        label: { type: "string" },
        dates: { description: "ISO date array or evidence reference." },
        prices: {
          description: "Close prices array or evidence reference (aliases: values, closes).",
        },
        values: { description: "Alias for prices." },
        closes: { description: "Alias for prices." },
        perYear: { type: "number", description: "Trading sessions per year (default: 252)." },
        riskFreePct: {
          type: "number",
          description: "Annual risk-free rate in percent (default: 0).",
        },
        series: {
          description:
            "Optional PriceSeries object { label?, dates, values/closes/prices, perYear? }.",
        },
        asset: { description: "Relative mode: asset PriceSeries object." },
        benchmark: { description: "Relative mode: benchmark PriceSeries object." },
      },
    },
  },
  {
    name: "quant_series",
    description:
      'Deterministic series alignment (operation="align") and simple returns (operation="simple_returns"). Supports {"ref":"ev_<8hex>","path":"..."} references. Persisted as compute evidence.',
    inputSchema: {
      type: "object",
      properties: {
        operation: { type: "string", enum: ["align", "simple_returns", "both"] },
        series: { description: "Array of { label, dates?, values/closes/prices }." },
        values: { description: "Numeric array or evidence reference for simple_returns." },
        prices: { description: "Alias for values." },
        closes: { description: "Alias for values." },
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

const BUILTIN_TOOL_NAMES = new Set(BUILTIN_TOOLS.map((tool) => tool.name));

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

function parseNumberArray(value: unknown, fieldName: string): number[] | { error: string } {
  if (!Array.isArray(value) || value.length === 0) {
    return { error: `"${fieldName}" must be a non-empty array of finite numbers` };
  }
  const out: number[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (!isFiniteNumber(item)) {
      return { error: `"${fieldName}[${i}]" must be a finite number` };
    }
    out.push(item);
  }
  return out;
}

function parseNullableNumberArray(
  value: unknown,
  fieldName: string,
): (number | null)[] | { error: string } {
  if (!Array.isArray(value) || value.length === 0) {
    return { error: `"${fieldName}" must be a non-empty array of numbers or nulls` };
  }
  const out: (number | null)[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (item !== null && !isFiniteNumber(item)) {
      return { error: `"${fieldName}[${i}]" must be a finite number or null` };
    }
    out.push(item);
  }
  return out;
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

function parsePriceSeriesObject(
  input: unknown,
  defaultLabel: string,
  fieldPrefix: string,
): PriceSeries | { error: string } {
  if (!isPlainRecord(input)) {
    return { error: `"${fieldPrefix}" must be an object with dates and prices/values` };
  }
  const label =
    typeof input.label === "string" && input.label.trim().length > 0
      ? input.label.trim()
      : defaultLabel;
  const dates = parseStringArray(input.dates, `${fieldPrefix}.dates`);
  if ("error" in dates) return dates;

  const rawValues = input.values ?? input.prices ?? input.closes;
  const values = parseNullableNumberArray(rawValues, `${fieldPrefix}.values`);
  if ("error" in values) return values;

  const rawPerYear = input.perYear ?? input.per_year ?? 252;
  if (!isFiniteNumber(rawPerYear) || rawPerYear <= 0) {
    return { error: `"${fieldPrefix}.perYear" must be a positive number` };
  }

  return { label, dates, values, perYear: rawPerYear };
}

function parseWaccInputs(args: Record<string, unknown>): WaccInputs | { error: string } {
  const requiredFields = [
    "risk_free_pct",
    "beta",
    "equity_risk_premium_pct",
    "cost_of_debt_pct",
    "tax_rate_pct",
    "equity_value",
    "debt_value",
  ] as const;

  for (const key of requiredFields) {
    if (!isFiniteNumber(args[key])) {
      return { error: `WACC input "${key}" must be a finite number` };
    }
  }

  return {
    risk_free_pct: args.risk_free_pct as number,
    beta: args.beta as number,
    equity_risk_premium_pct: args.equity_risk_premium_pct as number,
    cost_of_debt_pct: args.cost_of_debt_pct as number,
    tax_rate_pct: args.tax_rate_pct as number,
    equity_value: args.equity_value as number,
    debt_value: args.debt_value as number,
  };
}

function parseDcfInputs(args: Record<string, unknown>): DcfInputs | { error: string } {
  if (!isFiniteNumber(args.terminal_growth_pct)) {
    return { error: 'DCF input "terminal_growth_pct" must be a finite number' };
  }
  if (!isFiniteNumber(args.discount_pct)) {
    return { error: 'DCF input "discount_pct" must be a finite number' };
  }
  if (!isFiniteNumber(args.net_debt)) {
    return { error: 'DCF input "net_debt" must be a finite number' };
  }

  const out: DcfInputs = {
    terminal_growth_pct: args.terminal_growth_pct,
    discount_pct: args.discount_pct,
    net_debt: args.net_debt,
  };

  if (args.flows !== undefined) {
    const flows = parseNumberArray(args.flows, "flows");
    if ("error" in flows) return flows;
    out.flows = flows;
  }

  if (args.base !== undefined) {
    if (!isFiniteNumber(args.base)) {
      return { error: 'DCF input "base" must be a finite number' };
    }
    out.base = args.base;
  }

  if (args.stages !== undefined) {
    if (!Array.isArray(args.stages) || args.stages.length === 0) {
      return { error: 'DCF input "stages" must be a non-empty array of { years, growth_pct }' };
    }
    const stages: { years: number; growth_pct: number }[] = [];
    for (let i = 0; i < args.stages.length; i++) {
      const stage = args.stages[i];
      if (
        !isPlainRecord(stage) ||
        !isFiniteNumber(stage.years) ||
        !Number.isInteger(stage.years) ||
        stage.years <= 0 ||
        !isFiniteNumber(stage.growth_pct)
      ) {
        return {
          error: `DCF input "stages[${i}]" must have positive integer "years" and numeric "growth_pct"`,
        };
      }
      stages.push({ years: stage.years, growth_pct: stage.growth_pct });
    }
    out.stages = stages;
  }

  if (args.shares !== undefined) {
    if (!isFiniteNumber(args.shares)) {
      return { error: 'DCF input "shares" must be a finite number' };
    }
    out.shares = args.shares;
  }

  if (args.market_cap !== undefined) {
    if (!isFiniteNumber(args.market_cap)) {
      return { error: 'DCF input "market_cap" must be a finite number' };
    }
    out.market_cap = args.market_cap;
  }

  if (args.mid_year !== undefined) {
    if (typeof args.mid_year !== "boolean") {
      return { error: 'DCF input "mid_year" must be a boolean' };
    }
    out.mid_year = args.mid_year;
  }

  if (args.grid !== undefined) {
    if (!isPlainRecord(args.grid)) {
      return { error: 'DCF input "grid" must be an object with discount_pcts and growth_pcts' };
    }
    const discountPcts = parseNumberArray(args.grid.discount_pcts, "grid.discount_pcts");
    if ("error" in discountPcts) return discountPcts;
    const growthPcts = parseNumberArray(args.grid.growth_pcts, "grid.growth_pcts");
    if ("error" in growthPcts) return growthPcts;
    out.grid = { discount_pcts: discountPcts, growth_pcts: growthPcts };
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
  private httpServer: HttpServer | undefined;
  private boundPort: number | undefined;

  constructor(options: AnchorMcpHttpServerOptions) {
    this.options = options;
    this.maxPreviewBytes = options.maxPreviewBytes ?? MAX_MCP_PREVIEW_BYTES;
    this.defaultMaxToolCalls = options.maxToolCalls ?? DEFAULT_MAX_TOOL_CALLS;
    this.now = options.now ?? (() => new Date().toISOString());
    this.proxies = [
      ...(options.passthroughProxy ? [options.passthroughProxy] : []),
      ...(options.passthroughProxies ?? []),
    ];
  }

  /** Registers a research session with a cryptographically random 128-bit hex `runId`. */
  registerRun(sessionId: string, options?: RegisterRunOptions): string {
    const runId = randomBytes(16).toString("hex");
    this.runs.set(runId, {
      runId,
      sessionId,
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
      const tools: Array<Record<string, unknown>> = BUILTIN_TOOLS.map((tool) => ({ ...tool }));
      for (const proxy of this.proxies) {
        const upstreamTools = await proxy.listAllowedTools();
        for (const upstreamTool of upstreamTools) {
          tools.push({ ...upstreamTool });
        }
      }
      return { tools };
    });

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const toolName = request.params.name;
      const rawArgs = isPlainRecord(request.params.arguments) ? request.params.arguments : {};

      if (run.toolCallCount >= run.maxToolCalls) {
        const limitMessage = `Tool call limit exceeded (${run.maxToolCalls} calls max per run).`;
        this.options.onToolCalled?.({
          runId: run.runId,
          sessionId: run.sessionId,
          toolName,
          callCount: run.toolCallCount,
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
        toolName,
        callCount,
        status: "started",
      });

      const execution = await this.dispatchToolCall(run, toolName, rawArgs);
      const durationMs = Math.max(0, Date.now() - startedAt);
      this.options.onToolCalled?.({
        runId: run.runId,
        sessionId: run.sessionId,
        toolName,
        callCount,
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
    switch (toolName) {
      case "yahoo_quote":
        return await this.handleYahooQuote(run, rawArgs);
      case "yahoo_price_history":
        return await this.handleYahooPriceHistory(run, rawArgs);
      case "sec_company_facts":
        return await this.handleSecCompanyFacts(run, rawArgs);
      case "sec_filings":
        return await this.handleSecFilings(run, rawArgs);
      case "quant_dcf":
        return this.handleQuantDcf(run, rawArgs);
      case "quant_risk":
        return this.handleQuantRisk(run, rawArgs);
      case "quant_series":
        return this.handleQuantSeries(run, rawArgs);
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

  private resolveQuantArgs(
    run: RunContext,
    rawArgs: Record<string, unknown>,
  ):
    | { ok: true; value: Record<string, unknown>; inputs: string[] }
    | { ok: false; exec: InternalToolExecution } {
    const source = createRepositoryReferenceSource(this.options.repository, run.sessionId);
    try {
      const resolved = resolveReferences(rawArgs, source);
      if (!isPlainRecord(resolved.value)) {
        return {
          ok: false,
          exec: {
            result: textResult({ error: "Tool arguments must resolve to an object." }, true),
            failed: true,
            errorMessage: "Resolved arguments are not an object",
          },
        };
      }
      return { ok: true, value: resolved.value, inputs: resolved.inputs };
    } catch (error) {
      if (error instanceof ReferenceResolutionError) {
        return {
          ok: false,
          exec: {
            result: textResult(
              {
                error: error.message,
                code: error.code,
                ...(error.evidenceId !== undefined ? { evidenceId: error.evidenceId } : {}),
                ...(error.path !== undefined ? { path: error.path } : {}),
              },
              true,
            ),
            failed: true,
            errorMessage: error.message,
          },
        };
      }
      const msg = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        exec: {
          result: textResult({ error: msg }, true),
          failed: true,
          errorMessage: msg,
        },
      };
    }
  }

  private recordComputeResult(
    run: RunContext,
    source: string,
    title: string,
    computed: Record<string, unknown>,
    inputEvidenceIds: string[],
  ): InternalToolExecution {
    const timestamp = this.now();
    const rawPayload =
      inputEvidenceIds.length > 0 ? { ...computed, inputEvidenceIds } : { ...computed };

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

  private handleQuantDcf(run: RunContext, rawArgs: Record<string, unknown>): InternalToolExecution {
    const resolved = this.resolveQuantArgs(run, rawArgs);
    if (!resolved.ok) return resolved.exec;
    const args = resolved.value;

    const explicitMode = args.mode;
    if (explicitMode !== undefined && explicitMode !== "dcf" && explicitMode !== "wacc") {
      return {
        result: textResult({ error: 'quant_dcf "mode" must be "dcf" or "wacc".' }, true),
        failed: true,
        errorMessage: "Invalid quant_dcf mode",
      };
    }

    const mode: "dcf" | "wacc" =
      explicitMode ??
      (args.risk_free_pct !== undefined && args.discount_pct === undefined ? "wacc" : "dcf");

    if (mode === "wacc") {
      const inputs = parseWaccInputs(args);
      if ("error" in inputs) {
        return {
          result: textResult({ error: inputs.error }, true),
          failed: true,
          errorMessage: inputs.error,
        };
      }
      const wacc = waccOf(inputs);
      if ("error" in wacc) {
        return {
          result: textResult({ error: wacc.error }, true),
          failed: true,
          errorMessage: wacc.error,
        };
      }
      return this.recordComputeResult(run, "quant:wacc", "WACC Calculation", wacc, resolved.inputs);
    }

    const inputs = parseDcfInputs(args);
    if ("error" in inputs) {
      return {
        result: textResult({ error: inputs.error }, true),
        failed: true,
        errorMessage: inputs.error,
      };
    }
    const dcf = dcfOf(inputs);
    if ("error" in dcf) {
      return {
        result: textResult({ error: dcf.error }, true),
        failed: true,
        errorMessage: dcf.error,
      };
    }
    return this.recordComputeResult(run, "quant:dcf", "DCF Valuation", dcf, resolved.inputs);
  }

  private handleQuantRisk(
    run: RunContext,
    rawArgs: Record<string, unknown>,
  ): InternalToolExecution {
    const resolved = this.resolveQuantArgs(run, rawArgs);
    if (!resolved.ok) return resolved.exec;
    const args = resolved.value;

    const rawRiskFree = args.riskFreePct ?? args.risk_free_pct ?? 0;
    if (!isFiniteNumber(rawRiskFree)) {
      return {
        result: textResult({ error: '"riskFreePct" must be a finite number.' }, true),
        failed: true,
        errorMessage: "Invalid riskFreePct",
      };
    }

    // Benchmark-relative mode (relativeOf)
    if (args.benchmark !== undefined) {
      const assetInput = args.asset ??
        args.series ?? {
          label: args.label,
          dates: args.dates,
          values: args.values ?? args.prices ?? args.closes,
          perYear: args.perYear ?? args.per_year,
        };
      const asset = parsePriceSeriesObject(assetInput, "asset", "asset");
      if ("error" in asset) {
        return {
          result: textResult({ error: asset.error }, true),
          failed: true,
          errorMessage: asset.error,
        };
      }
      const benchmark = parsePriceSeriesObject(args.benchmark, "benchmark", "benchmark");
      if ("error" in benchmark) {
        return {
          result: textResult({ error: benchmark.error }, true),
          failed: true,
          errorMessage: benchmark.error,
        };
      }
      const rel = relativeOf(asset, benchmark, rawRiskFree);
      if ("error" in rel) {
        return {
          result: textResult({ error: rel.error }, true),
          failed: true,
          errorMessage: rel.error,
        };
      }
      return this.recordComputeResult(
        run,
        "quant:relative",
        `Relative Risk (${asset.label} vs ${benchmark.label})`,
        rel,
        resolved.inputs,
      );
    }

    // Single-series mode (riskOf)
    const seriesInput = args.series ?? {
      label: args.label,
      dates: args.dates,
      values: args.values ?? args.prices ?? args.closes,
      perYear: args.perYear ?? args.per_year,
    };
    const series = parsePriceSeriesObject(seriesInput, "asset", "series");
    if ("error" in series) {
      return {
        result: textResult({ error: series.error }, true),
        failed: true,
        errorMessage: series.error,
      };
    }

    const risk = riskOf(series, rawRiskFree);
    if ("error" in risk) {
      return {
        result: textResult({ error: risk.error }, true),
        failed: true,
        errorMessage: risk.error,
      };
    }
    return this.recordComputeResult(
      run,
      "quant:risk",
      `Risk Metrics (${series.label})`,
      risk,
      resolved.inputs,
    );
  }

  private handleQuantSeries(
    run: RunContext,
    rawArgs: Record<string, unknown>,
  ): InternalToolExecution {
    const resolved = this.resolveQuantArgs(run, rawArgs);
    if (!resolved.ok) return resolved.exec;
    const args = resolved.value;

    const explicitOp = args.operation;
    if (
      explicitOp !== undefined &&
      explicitOp !== "align" &&
      explicitOp !== "simple_returns" &&
      explicitOp !== "both"
    ) {
      return {
        result: textResult(
          { error: 'quant_series "operation" must be "align", "simple_returns", or "both".' },
          true,
        ),
        failed: true,
        errorMessage: "Invalid quant_series operation",
      };
    }

    const op: "align" | "simple_returns" | "both" =
      explicitOp ?? (args.series !== undefined ? "align" : "simple_returns");

    if (op === "simple_returns") {
      const rawValues = args.values ?? args.prices ?? args.closes;
      const values = parseNumberArray(rawValues, "values");
      if ("error" in values) {
        return {
          result: textResult({ error: values.error }, true),
          failed: true,
          errorMessage: values.error,
        };
      }
      if (values.length < 2) {
        return {
          result: textResult({ error: "simple_returns requires at least 2 values." }, true),
          failed: true,
          errorMessage: "Not enough values for simple_returns",
        };
      }
      if (values.some((v) => v <= 0)) {
        return {
          result: textResult(
            { error: "simple_returns requires all values to be strictly positive." },
            true,
          ),
          failed: true,
          errorMessage: "Non-positive value in simple_returns",
        };
      }
      const returns = simpleReturns(values);
      return this.recordComputeResult(
        run,
        "quant:series",
        "Simple Returns",
        { returns, count: returns.length },
        resolved.inputs,
      );
    }

    if (!Array.isArray(args.series) || args.series.length === 0) {
      return {
        result: textResult({ error: 'quant_series requires a non-empty "series" array.' }, true),
        failed: true,
        errorMessage: "Missing series array",
      };
    }

    const seriesList: Series[] = [];
    for (let i = 0; i < args.series.length; i++) {
      const entry = args.series[i];
      if (!isPlainRecord(entry)) {
        return {
          result: textResult({ error: `"series[${i}]" must be an object.` }, true),
          failed: true,
          errorMessage: "Invalid series entry",
        };
      }
      const label =
        typeof entry.label === "string" && entry.label.trim().length > 0
          ? entry.label.trim()
          : `series_${i + 1}`;
      const values = parseNullableNumberArray(
        entry.values ?? entry.prices ?? entry.closes,
        `series[${i}].values`,
      );
      if ("error" in values) {
        return {
          result: textResult({ error: values.error }, true),
          failed: true,
          errorMessage: values.error,
        };
      }
      let dates: string[] | undefined;
      if (entry.dates !== undefined) {
        const parsedDates = parseStringArray(entry.dates, `series[${i}].dates`);
        if ("error" in parsedDates) {
          return {
            result: textResult({ error: parsedDates.error }, true),
            failed: true,
            errorMessage: parsedDates.error,
          };
        }
        dates = parsedDates;
      }
      seriesList.push({
        label,
        values,
        ...(dates !== undefined ? { dates } : {}),
      });
    }

    const aligned = align(seriesList);
    if ("error" in aligned) {
      return {
        result: textResult({ error: aligned.error }, true),
        failed: true,
        errorMessage: aligned.error,
      };
    }

    const payload: Record<string, unknown> = {
      labels: seriesList.map((s) => s.label),
      ...(aligned.dates !== undefined ? { dates: aligned.dates } : {}),
      columns: aligned.columns,
    };

    if (op === "both") {
      payload.returns = aligned.columns.map((col) =>
        col.length >= 2 && col.every((v) => v > 0) ? simpleReturns(col) : [],
      );
    }

    return this.recordComputeResult(
      run,
      "quant:series",
      op === "both" ? "Aligned Series & Returns" : "Aligned Series",
      payload,
      resolved.inputs,
    );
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

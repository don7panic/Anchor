import { randomBytes, randomUUID } from "node:crypto";
import {
  type Server as HttpServer,
  type IncomingMessage,
  type ServerResponse,
  createServer,
} from "node:http";
import type { AddressInfo } from "node:net";
import type {
  ClarificationSet,
  EvidenceRecord,
  NormalizedErrorCode,
  SpecialistRole,
  ToolErrorCode,
} from "@anchor/shared";
import { askUserRequestSchema, marketSearchQuerySchema, marketSymbolSchema } from "@anchor/shared";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { SPECIALIST_ROLES, getSpecialist, isSpecialistRole } from "../agents/specialists.js";
import type { AnchorRepository } from "../db/repository.js";
import { SkillNotFoundError, listSkillCatalog, loadCatalogSkill } from "../skills/loader.js";
import {
  QUANT_TOOL_DEFINITIONS,
  QUANT_TOOL_EXAMPLES,
  type QuantToolExecutionResult,
  type QuantToolName,
  executeQuantTool,
  isQuantToolName,
} from "./compute-tools.js";
import type { FuyaoLifecycle } from "./fuyao-lifecycle.js";
import type { LongportLifecycle } from "./longport-lifecycle.js";
import {
  type PassthroughMcpProxy,
  type PassthroughRunContext,
  ProxyRunInactiveError,
  ToolNotAllowedError,
} from "./passthrough-proxy.js";
import { DataSourceError } from "./providers/data-source-error.js";
import {
  DEFAULT_FUND_FLOW_DAYS,
  EASTMONEY_FUND_FLOW_SOURCE,
  type EastmoneyFundFlowOptions,
  type EastmoneyFundFlowResult,
  type FundFlowPeriod,
  MAX_FUND_FLOW_DAYS,
  MIN_FUND_FLOW_DAYS,
  fetchEastmoneyFundFlow,
} from "./providers/eastmoney-fund-flow.js";
import {
  ANNOUNCEMENT_CATEGORIES,
  type AnnouncementCategory,
  DEFAULT_ANNOUNCEMENTS_LIMIT,
  DEFAULT_ANNOUNCEMENTS_PAGE,
  DEFAULT_FUNDAMENTALS_PERIODS,
  EASTMONEY_ANNOUNCEMENTS_SOURCE,
  EASTMONEY_FUNDAMENTALS_SOURCE,
  type EastmoneyAnnouncementsOptions,
  type EastmoneyAnnouncementsResult,
  type EastmoneyFundamentalsOptions,
  type EastmoneyFundamentalsResult,
  MAX_ANNOUNCEMENTS_LIMIT,
  MAX_ANNOUNCEMENTS_PAGE,
  MAX_FUNDAMENTALS_PERIODS,
  MIN_ANNOUNCEMENTS_LIMIT,
  MIN_ANNOUNCEMENTS_PAGE,
  MIN_FUNDAMENTALS_PERIODS,
  fetchEastmoneyAnnouncements,
  fetchEastmoneyFundamentals,
} from "./providers/eastmoney-fundamentals.js";
import {
  ALL_MACRO_SERIES_IDS,
  MARKET_PRESET_NAMES,
  type MacroSeriesOptions,
  type MacroSeriesResult,
  type MarketPreset,
  type MarketViewOptions,
  type MarketViewResult,
  fetchMacroSeries,
  fetchYahooMarketView,
} from "./providers/market-macro.js";
import {
  CONTROLLED_FIND_INSTRUMENT_SOURCES,
  CONTROLLED_PRICE_HISTORY_SOURCES,
  CONTROLLED_QUOTE_SOURCES,
  INSTRUMENT_SEARCH_SOURCES,
  type InstrumentSearchSource,
  MARKET_DATA_SOURCES,
  type MarketRouterProviders,
  type PriceHistoryDataSource,
  QUOTE_DATA_SOURCES,
  type QuoteDataSource,
  fetchRoutedPriceHistory,
  fetchRoutedQuote,
  searchRoutedInstruments,
} from "./providers/market-router.js";
import {
  type PredictionMarketSearchOptions,
  type PredictionMarketSearchResult,
  fetchPolymarketPredictionMarkets,
} from "./providers/polymarket.js";
import {
  SEC_PERIOD_TYPES,
  SEC_STATEMENT_TYPES,
  type SecPeriodType,
  type SecStatementType,
  type SecStatementsOptions,
  type SecStatementsResult,
  fetchSecStatements,
} from "./providers/sec-edgar.js";
import { expectedMarketTitle } from "./providers/symbol-normalizer.js";
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDateString = (value: unknown): value is string => {
  if (typeof value !== "string" || !ISO_DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};
const isCurrencyCode = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Z]{3}$/.test(value);
const isUnitString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;
import { compsRequest, fetchYahooComps, yahooCompsTitle } from "./providers/yahoo-comps.js";
import {
  fetchYahooCorporateActions,
  fetchYahooNews,
  validActionWindow,
} from "./providers/yahoo-research.js";
import {
  YahooSummaryInvalidFieldError,
  type YahooSummaryKind,
  YahooSummaryNoDataError,
  type YahooSummaryOptions,
  fetchYahooSummary,
  summaryTicker,
  yahooSummaryTitle,
} from "./providers/yahoo-summary.js";
import type {
  YahooPriceHistoryOptions,
  YahooPriceInterval,
  YahooPriceRange,
  YahooProviderOptions,
} from "./providers/yahoo.js";
import {
  ID as EVIDENCE_ID_RE,
  ReferenceResolutionError,
  createRepositoryReferenceSource,
  resolveEvidencePath,
} from "./references.js";

export const MAX_MCP_PREVIEW_BYTES = 12 * 1024;
export const DEFAULT_MAX_TOOL_CALLS = 30;
export const DEFAULT_MAX_DATA_REQUESTS = 6;
const MAX_REQUEST_BODY_BYTES = 4 * 1024 * 1024;
const MAX_RUN_AGENT_BRIEF_CHARS = 4000;
const MAX_RUN_AGENT_EVIDENCE_IDS = 8;
const MAX_RUN_AGENTS_TASKS = 4;
const TOOL_DEDUP_TTL_MS = 5 * 60 * 1000;
const MAX_TOOL_DEDUP_ENTRIES = 1000;

const DEDUP_CACHEABLE_TOOLS: ReadonlySet<string> = new Set([
  "yahoo_price_history",
  "yahoo_quote",
  "yahoo_profile",
  "yahoo_estimates",
  "yahoo_comps",
  "yahoo_news",
  "eastmoney_fund_flow",
  "cn_hk_fundamentals",
  "cn_hk_announcements",
  "longport_financial_report",
  "longport_financial_report_latest",
  "longport_filings",
]);

const PROFILE_OPTIONAL_MISSING: ReadonlySet<string> = new Set([
  "financialData.reportingPeriod",
  "defaultKeyStatistics.currency",
  "summaryDetail.dividendRate",
  "summaryDetail.dividendYield",
  "summaryDetail.payoutRatio",
  "summaryDetail.beta",
  "defaultKeyStatistics.beta",
  "defaultKeyStatistics.pegRatio",
  "defaultKeyStatistics.floatShares",
  "defaultKeyStatistics.earningsQuarterlyGrowth",
  "defaultKeyStatistics.lastFiscalYearEnd",
  "defaultKeyStatistics.nextFiscalYearEnd",
  "defaultKeyStatistics.mostRecentQuarter",
  "financialData.debtToEquity",
  "financialData.currentRatio",
  "financialData.quickRatio",
  "financialData.earningsGrowth",
  "financialData.revenueGrowth",
  "financialData.freeCashflow",
  "financialData.operatingCashflow",
  "assetProfile.fullTimeEmployees",
  "summaryProfile.sector",
  "summaryProfile.industry",
  "summaryProfile.country",
  "summaryProfile.fullTimeEmployees",
  "summaryProfile.longBusinessSummary",
]);

const ESTIMATES_NON_GAP_METADATA: ReadonlySet<string> = new Set([
  "earningsTrend.defaultMethodology",
  "earningsHistory.defaultMethodology",
  "financialData.targetHorizon",
  "calendarEvents.earnings.currencyAndFiscalPeriod",
  "calendarEvents.earnings.numberOfAnalysts",
  "calendarEvents.earnings.earningsCallDate",
  "calendarEvents.earnings.defaultMethodology",
  "calendarEvents.earnings.isEarningsDateEstimate",
]);

function canonicalArgsJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalArgsJson(item === undefined ? null : item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const parts: string[] = [];
  for (const key of keys) {
    const val = record[key];
    if (val === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${canonicalArgsJson(val)}`);
  }
  return `{${parts.join(",")}}`;
}

function shouldRecordPartialSummaryGap(
  kind: YahooSummaryKind,
  payload: { quoteType: string | null; coverage: { missing: string[] } },
): boolean {
  const missing = payload.coverage.missing;
  if (missing.length === 0) return false;
  if (kind === "profile") {
    if (payload.quoteType === "ETF" || payload.quoteType === "MUTUALFUND") {
      return true;
    }
    return missing.some((item) => !PROFILE_OPTIONAL_MISSING.has(item));
  }
  if (kind === "estimates") {
    return missing.some((item) => !ESTIMATES_NON_GAP_METADATA.has(item));
  }
  return true;
}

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
  errorCode?: ToolErrorCode | undefined;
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
  generation?: number | undefined;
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
  marketRouter?: MarketRouterProviders | undefined;
  eastmoneyFundFlow?: (options: EastmoneyFundFlowOptions) => Promise<EastmoneyFundFlowResult>;
  eastmoneyFundamentals?: (
    options: EastmoneyFundamentalsOptions,
  ) => Promise<EastmoneyFundamentalsResult>;
  eastmoneyAnnouncements?: (
    options: EastmoneyAnnouncementsOptions,
  ) => Promise<EastmoneyAnnouncementsResult>;
  marketView?: (options?: MarketViewOptions) => Promise<unknown>;
  macroSeries?: (options: MacroSeriesOptions) => Promise<unknown>;
  predictionMarkets?: (options: PredictionMarketSearchOptions) => Promise<unknown>;
  secStatements?: (options: SecStatementsOptions) => Promise<unknown>;
}

export interface AnchorMcpHttpServerOptions {
  repository: Pick<
    AnchorRepository,
    "recordEvidence" | "getEvidence" | "listEvidence" | "createClarificationSet"
  >;
  expectedPort?: number | undefined;
  maxPreviewBytes?: number | undefined;
  maxToolCalls?: number | undefined;
  skillsDir?: string | undefined;
  yahooProviderOptions?: YahooProviderOptions | undefined;
  yahooSummaryOptions?: YahooSummaryOptions | undefined;
  providers?: BuiltinDataProviders | undefined;
  passthroughProxy?: PassthroughMcpProxy | undefined;
  passthroughProxies?: readonly PassthroughMcpProxy[] | undefined;
  longport?: LongportLifecycle | undefined;
  fuyao?: FuyaoLifecycle | undefined;
  onEvidenceRecorded?: ((record: EvidenceRecord) => void) | undefined;
  onToolCalled?: ((event: McpToolCalledEvent) => void) | undefined;
  onDataSourceError?: ((event: McpDataSourceErrorEvent) => void) | undefined;
  onClarificationAsked?: ((set: ClarificationSet) => void | Promise<void>) | undefined;
  onRunAgent?: RunAgentHandler | undefined;
  now?: (() => string) | undefined;
}

export interface RegisterRunOptions {
  catalogOnly?: boolean;
  terminalReadOnly?: boolean;
  terminalNoTools?: boolean;
  maxToolCalls?: number | undefined;
  sharedBudget?: { used: number; limit: number; softLimit?: number | undefined } | undefined;
  allowDelegation?: boolean | undefined;
  allowClarification?: boolean | undefined;
  specialistRole?: SpecialistRole | undefined;
  turnId?: string | undefined;
  generation?: number | undefined;
}

export const QUANT_CIRCUIT_BREAKER_THRESHOLD = 3;

const QUANT_CIRCUIT_BREAKER_GUIDANCE =
  "Do NOT retry this tool in this run. Proceed with available evidence and disclose uncomputed metrics as a limitation.";

type RunLifecycleState = "active" | "cancelled" | "expired";

interface RunContext {
  catalogOnly: boolean;
  terminalReadOnly: boolean;
  terminalNoTools: boolean;
  runId: string;
  sessionId: string;
  readonly turnId?: string | undefined;
  readonly generation: number;
  lifecycle: RunLifecycleState;
  allowDelegation: boolean;
  allowClarification: boolean;
  specialistRole?: SpecialistRole | undefined;
  specialistToolAllowlist?: ReadonlySet<string> | undefined;
  toolsListed: boolean;
  clarificationAsked: boolean;
  toolCallCount: number;
  maxToolCalls: number;
  sharedBudget?: { used: number; limit: number; softLimit?: number | undefined } | undefined;
  dataRequestConcurrency: DataRequestConcurrencyController;
  consecutiveQuantFailures: Map<string, number>;
}

interface DataRequestWaiter {
  runId: string;
  resolve: (release: () => void) => void;
  reject: (error: unknown) => void;
}

class DataRequestConcurrencyController {
  private inFlight = 0;
  private readonly queue: DataRequestWaiter[] = [];

  constructor(private readonly limit: number) {}

  acquire(runId: string): Promise<() => void> {
    if (this.inFlight < this.limit) {
      this.inFlight += 1;
      return Promise.resolve(this.createRelease());
    }
    return new Promise<() => void>((resolve, reject) => {
      this.queue.push({ runId, resolve, reject });
    });
  }

  cancel(runId: string, error: unknown): void {
    const retained: DataRequestWaiter[] = [];
    for (const waiter of this.queue) {
      if (waiter.runId === runId) waiter.reject(error);
      else retained.push(waiter);
    }
    this.queue.splice(0, this.queue.length, ...retained);
  }

  private createRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.inFlight -= 1;
      this.drain();
    };
  }

  private drain(): void {
    while (this.inFlight < this.limit && this.queue.length > 0) {
      const waiter = this.queue.shift() as DataRequestWaiter;
      this.inFlight += 1;
      waiter.resolve(this.createRelease());
    }
  }
}

class RunLifecycleError extends Error {
  constructor(
    readonly errorCode: "RUN_CANCELLED" | "RUN_EXPIRED",
    message: string,
  ) {
    super(message);
  }
}

export class RunAgentLifecycleError extends Error {
  constructor(
    readonly errorCode: "RUN_CANCELLED" | "RUN_EXPIRED",
    message: string,
  ) {
    super(message);
  }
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
  errorCode?: ToolErrorCode | undefined;
}

interface ScreenInputRow {
  ciks: string[];
  name: string | null;
  symbols: string[];
  value: number | null;
  unit: string | null;
  unit_group: string | null;
  period_start: string | null;
  period_end: string | null;
  derivation: string | null;
  missing_because: string | null;
  accession: string | null;
}

const MARKET_SYMBOL_RE = /^[A-Z0-9^=._-]{1,20}$/;

const BUILTIN_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "yahoo_quote",
    description:
      'Fetch latest market quote with automatic multi-market routing (Tencent/Eastmoney/Yahoo for A-shares & HK equities, Yahoo for US equities, OKX/Binance/Yahoo for crypto). Optional "source" overrides routing without silent fallback. Automatically persisted to the session evidence ledger as ev_<8hex>.',
    inputSchema: {
      type: "object",
      properties: {
        ticker: {
          type: "string",
          description: "Stock or crypto ticker symbol (e.g. AAPL, 600519.SH, 0700.HK, BTC-USD).",
        },
        source: {
          type: "string",
          enum: [...QUOTE_DATA_SOURCES],
          description:
            'Optional data source override (default "auto"). Explicit source disables fallback.',
        },
      },
      required: ["ticker"],
    },
  },
  {
    name: "yahoo_price_history",
    description:
      'Fetch market OHLCV plus independent split/dividend-adjusted research bars at "adjusted" (dates, closes, highs, lows, status, coverage, currency, interval, perYear) with automatic multi-market routing (Tencent/Eastmoney/Yahoo for A/HK, Yahoo/Sina for US daily, OKX/Binance/Yahoo for crypto). Note: Sina US fallback is unadjusted (for price/chart reference only, not adjusted return/risk calculations) and OKX/Binance crypto bars are denominated in USDT. Use {"ref":"ev_<8hex>","path":"adjusted"} for risk, portfolios and indicators. Automatically persisted as ev_<8hex>.',
    inputSchema: {
      type: "object",
      properties: {
        ticker: {
          type: "string",
          description: "Stock or crypto ticker symbol (e.g. AAPL, 600519.SH, 0700.HK, BTC-USD).",
        },
        range: {
          type: "string",
          enum: ["5d", "1mo", "3mo", "6mo", "1y", "2y", "5y", "10y", "ytd", "max"],
        },
        interval: {
          type: "string",
          enum: ["1d", "5d", "1wk", "1mo", "3mo"],
        },
        source: {
          type: "string",
          enum: [...MARKET_DATA_SOURCES],
          description:
            'Optional data source override (default "auto"). Explicit source disables fallback.',
        },
      },
      required: ["ticker"],
    },
  },
  {
    name: "yahoo_profile",
    description:
      "Fetch bounded Yahoo Finance company profile, valuation and financial snapshots. Check module currency, coverage.missing and collectedAt; observedAt is unknown. Automatically persisted as ev_<8hex>.",
    inputSchema: {
      type: "object",
      properties: { ticker: { type: "string", maxLength: 32 } },
      required: ["ticker"],
    },
  },
  {
    name: "yahoo_estimates",
    description:
      "Fetch Yahoo Finance analyst EPS/revenue estimates, revisions, targets, recommendations, surprises and earnings calendar. Use explicit forecast endDate, currency, methodology, units, collectedAt and coverage.missing; observedAt is unknown. Automatically persisted as ev_<8hex>.",
    inputSchema: {
      type: "object",
      properties: { ticker: { type: "string", maxLength: 32 } },
      required: ["ticker"],
    },
  },
  {
    name: "yahoo_find_instrument",
    description:
      "Search instrument identity (up to 12 candidates) with automatic routing (Eastmoney for Chinese names and 6-digit A-share codes, Yahoo for English/global symbols). Verify exchange and symbol before fetching financial data. Search results are observed at collection time, coverage unknown. Automatically recorded as evidence.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 1, maxLength: 80 },
        source: {
          type: "string",
          enum: [...INSTRUMENT_SEARCH_SOURCES],
          description: 'Optional search source override (default "auto").',
        },
      },
      required: ["query"],
    },
  },
  {
    name: "eastmoney_fund_flow",
    description:
      "Fetch free Eastmoney A-share (SH/SZ/BJ) and HK equity capital flow (main, super-large, large, medium, small net inflows and summary). Supports A-share and HK equity symbols only. Automatically persisted as ev_<8hex>.",
    inputSchema: {
      type: "object",
      properties: {
        ticker: {
          type: "string",
          maxLength: 32,
          description: "A-share or HK equity symbol (e.g. 600519.SH, 000001.SZ, 0700.HK).",
        },
        period: {
          type: "string",
          enum: ["daily", "min"],
          description: 'Capital flow cadence: "daily" (default) or "min".',
        },
        days: {
          type: "integer",
          minimum: MIN_FUND_FLOW_DAYS,
          maximum: MAX_FUND_FLOW_DAYS,
          description: `Number of recent points to return (${MIN_FUND_FLOW_DAYS}–${MAX_FUND_FLOW_DAYS}, default ${DEFAULT_FUND_FLOW_DAYS}).`,
        },
      },
      required: ["ticker"],
    },
  },
  {
    name: "cn_hk_fundamentals",
    description:
      "Fetch free Eastmoney multi-period core financial indicators (revenue, profit, EPS, ROE, margins, leverage, cash flow ratios) plus optional A-share earnings forecasts for A-shares (SH/SZ/BJ) and HK equities. For HK equities, reportingCurrency is null (reporting_currency_unverified) and valuationCurrency is HKD — never mix unverified financial statement figures with HKD valuation. Automatically persisted as ev_<8hex>.",
    inputSchema: {
      type: "object",
      properties: {
        ticker: {
          type: "string",
          maxLength: 32,
          description:
            "A-share or HK equity symbol (e.g. 600519.SS, 000001.SZ, 835185.BJ, 0700.HK).",
        },
        periods: {
          type: "integer",
          minimum: MIN_FUNDAMENTALS_PERIODS,
          maximum: MAX_FUNDAMENTALS_PERIODS,
          description: `Number of recent reporting periods (${MIN_FUNDAMENTALS_PERIODS}–${MAX_FUNDAMENTALS_PERIODS}, default ${DEFAULT_FUNDAMENTALS_PERIODS}).`,
        },
        includeForecast: {
          type: "boolean",
          description:
            "Whether to include A-share earnings forecasts (default true; ignored for HK equities).",
        },
      },
      required: ["ticker"],
    },
  },
  {
    name: "cn_hk_announcements",
    description:
      "Fetch free Eastmoney official announcement metadata (title, noticeDate, publishedAt, categories, official detail URL) for A-shares (SH/SZ/CYB/BJ) and HK equities. Full text and PDFs are unavailable (coverage.gaps always includes full_text_unavailable). Automatically persisted as ev_<8hex>.",
    inputSchema: {
      type: "object",
      properties: {
        ticker: {
          type: "string",
          maxLength: 32,
          description:
            "A-share or HK equity symbol (e.g. 600519.SS, 000001.SZ, 835185.BJ, 0700.HK).",
        },
        limit: {
          type: "integer",
          minimum: MIN_ANNOUNCEMENTS_LIMIT,
          maximum: MAX_ANNOUNCEMENTS_LIMIT,
          description: `Number of announcements per page (${MIN_ANNOUNCEMENTS_LIMIT}–${MAX_ANNOUNCEMENTS_LIMIT}, default ${DEFAULT_ANNOUNCEMENTS_LIMIT}).`,
        },
        page: {
          type: "integer",
          minimum: MIN_ANNOUNCEMENTS_PAGE,
          maximum: MAX_ANNOUNCEMENTS_PAGE,
          description: `Page index (${MIN_ANNOUNCEMENTS_PAGE}–${MAX_ANNOUNCEMENTS_PAGE}, default ${DEFAULT_ANNOUNCEMENTS_PAGE}).`,
        },
        category: {
          type: "string",
          enum: [...ANNOUNCEMENT_CATEGORIES],
          description:
            'Announcement category filter: "all" (default), "financial_report", "major_event", or "financing" (A-shares only; HK always returns all).',
        },
      },
      required: ["ticker"],
    },
  },
  {
    name: "yahoo_news",
    description:
      "Search up to 20 Yahoo Finance news headlines with publisher, original public Yahoo article link, actual publication time and related symbols when available. Full text, historical pagination, sentiment and causal impact are unavailable. Search may return unrelated or no articles. Automatically recorded as evidence.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", minLength: 1, maxLength: 80 } },
      required: ["query"],
    },
  },
  {
    name: "yahoo_corporate_actions",
    description:
      "Fetch Yahoo chart dividends and vendor-reported price adjustment events in a UTC request window [startDate, endDate), at most 3660 days and 100 events per type. Uses vendor event timestamps, exchange-local dates, chart currency and vendor-reported dividend amount (payment date and original declared amount unverified). The legacy splits array and splitRatio preserve Yahoo events.splits ratios; these may reflect spin-offs or other adjustments, actual legal action type is unverified. Coverage unknown. Do not add dividends again to split/dividend-adjusted price returns. Automatically recorded as evidence.",
    inputSchema: {
      type: "object",
      properties: {
        ticker: { type: "string", maxLength: 32 },
        startDate: { type: "string", format: "date" },
        endDate: { type: "string", format: "date" },
      },
      required: ["ticker", "startDate", "endDate"],
    },
  },
  {
    name: "yahoo_comps",
    description:
      "Compare an equity with 3–8 user-specified distinct peers using fixed Yahoo valuation fields. Per-metric valid counts, median, range and target premium percent; see sample currencies, periods, exclusions and coverage. Automatically persisted as ev_<8hex>.",
    inputSchema: {
      type: "object",
      properties: {
        ticker: { type: "string", maxLength: 32 },
        peers: {
          type: "array",
          minItems: 3,
          maxItems: 8,
          items: { type: "string", maxLength: 32 },
        },
      },
      required: ["ticker", "peers"],
    },
  },
  {
    name: "yahoo_ownership",
    description:
      "Fetch bounded Yahoo institution/fund holder reports, major holder breakdown and insider transactions. Use reportDate/startDate and explicit units; major holder observation date and value currency may be unknown. Limited provider coverage, not complete 13F/Form 4 history. Automatically persisted as ev_<8hex>.",
    inputSchema: {
      type: "object",
      properties: { ticker: { type: "string", maxLength: 32 } },
      required: ["ticker"],
    },
  },
  {
    name: "markets",
    description:
      "Fetch a bounded Yahoo market cross-section for explicit symbols, one of major_indices, sector_etfs, fx_commodity, vix_term_structure (with termStructure regime summary), cross_asset, commodities, or global_indices, or a bounded Yahoo screener. The sample and coverage are explicit and do not represent the full market. Automatically persisted as ev_<8hex>.",
    inputSchema: {
      type: "object",
      properties: {
        symbols: { type: "array", items: { type: "string" }, maxItems: 50 },
        preset: { type: "string", enum: [...MARKET_PRESET_NAMES] },
        screener: { type: "string", maxLength: 40 },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
    },
  },
  {
    name: "prediction_markets",
    description:
      "Search bounded open Polymarket prediction markets through the public Gamma API. Results retain market identity, event title, question, expiry, observed time, bounded odds, source URL, public links, coverage gaps and the page range. Closed, expired, duplicate, malformed or invalid-odds records are disclosed as data gaps.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 2, maxLength: 100 },
        limit: { type: "integer", minimum: 1, maximum: 20, default: 10 },
        offset: { type: "integer", minimum: 0, maximum: 10000, default: 0 },
      },
      required: ["query"],
    },
  },
  {
    name: "macro_series",
    description:
      "Fetch a bounded public BLS (CPI/unemployment), Treasury constant-maturity yield (DGS1..DGS30), or FRED public CSV macroeconomic series (GDPC1, PAYEMS, ICSA, PCEPILFE, CPILFESL, T10YIE, T5YIE, DFF, SOFR, T10Y2Y, BAMLH0A0HYM2, BAMLC0A0CM, VIXCLS). Each observation retains frequency, unit, observation date, release-time knowledge and source coverage. Automatically persisted as ev_<8hex>.",
    inputSchema: {
      type: "object",
      properties: {
        seriesId: {
          type: "string",
          enum: [...ALL_MACRO_SERIES_IDS],
        },
        startYear: { type: "integer", minimum: 1900, maximum: 9999 },
        endYear: { type: "integer", minimum: 1900, maximum: 9999 },
        limit: { type: "integer", minimum: 1, maximum: 366 },
      },
      required: ["seriesId"],
    },
  },
  {
    name: "sec_statements",
    description:
      "Fetch free official US-GAAP annual (10-K) or standalone quarterly (10-Q) financial statements (income statement, balance sheet, cash flow) for US-listed companies from SEC EDGAR Company Facts. Use as a fallback when Longbridge financial tools are not configured. Automatically persisted as ev_<8hex>.",
    inputSchema: {
      type: "object",
      properties: {
        ticker: {
          type: "string",
          description: "US equity ticker symbol (e.g. AAPL, MSFT, NVDA).",
        },
        statement: {
          type: "string",
          enum: [...SEC_STATEMENT_TYPES],
          description: "Statement scope: income_statement, balance_sheet, cash_flow, or all.",
        },
        period: {
          type: "string",
          enum: [...SEC_PERIOD_TYPES],
          description: "Filing cadence: annual (10-K) or quarterly (10-Q).",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 3,
          description: "Number of recent periods to return (1–3, default 3).",
        },
      },
      required: ["ticker"],
    },
  },
  {
    name: "screen",
    description:
      "Run a bounded sector financial screen from Longbridge annual statement evidence already recorded in this session. Rows require the same fiscal period, currency and metric unit before they are passed to quant_screen.",
    inputSchema: {
      type: "object",
      properties: {
        evidenceIds: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 50 },
        evidence: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 50 },
        metric: {
          type: "string",
          description: "Longbridge statement metric key, for example revenue or netIncome.",
        },
        periodEnd: { type: "string", format: "date" },
        priorPeriodEnd: { type: "string", format: "date" },
        rankBy: { type: "string", enum: ["value", "change_pct", "change"] },
        order: { type: "string", enum: ["desc", "asc"] },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      required: ["evidenceIds", "metric"],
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

const ASK_USER_TOOL_DEFINITION: McpToolDefinition = {
  name: "ask_user",
  description:
    'Ask the user one to three structured clarification questions and pause research. MUST strictly match the user\'s language: when the user asks in Chinese, every prompt and every option.label (including custom options like "其他标的") MUST be in Simplified Chinese, NEVER English.',
  inputSchema: {
    type: "object",
    properties: {
      questions: {
        type: "array",
        minItems: 1,
        maxItems: 3,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "prompt", "options"],
          properties: {
            id: { type: "string" },
            prompt: {
              type: "string",
              description:
                'Clarification question text shown to the user. MUST match the user\'s language: when the user asks in Chinese, write natural Simplified Chinese (e.g. "您希望分析哪只股票？"), NEVER English (e.g. "Which stock should I analyze?").',
            },
            options: {
              type: "array",
              minItems: 2,
              maxItems: 4,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["id", "label"],
                properties: {
                  id: { type: "string" },
                  label: {
                    type: "string",
                    description:
                      'Option button label shown to the user. MUST match the user\'s language: when the user asks in Chinese, write Simplified Chinese for EVERY option including custom catch-all options (e.g. "其他标的"), NEVER "Other / Custom".',
                  },
                  custom: {
                    type: "boolean",
                    description:
                      'Only set custom: true on a single catch-all option (e.g. "其他标的" in Chinese or "Other / Custom" in English); concrete choices like "AAPL" MUST have custom: false.',
                  },
                },
              },
            },
            allowCustom: { type: "boolean" },
          },
        },
      },
    },
    required: ["questions"],
  },
};

const CLARIFICATION_ID_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const CUSTOM_OPTION_LABEL_RE = /其他|自定义|other|custom/i;
const ASK_USER_MINIMAL_EXAMPLE =
  '{"questions":[{"id":"q1","prompt":"您希望分析哪只股票？","options":[{"id":"opt_1","label":"AAPL"},{"id":"opt_2","label":"NVDA"},{"id":"opt_3","label":"其他标的","custom":true}]}]}';

function firstNonEmptyString(...candidates: unknown[]): string | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return undefined;
}

function normalizeClarificationId(
  rawId: unknown,
  fallbackPrefix: string,
  index: number,
  usedIds: Set<string>,
): string {
  if (typeof rawId === "string") {
    const candidate = rawId.trim().toLowerCase();
    if (CLARIFICATION_ID_RE.test(candidate) && !usedIds.has(candidate)) {
      usedIds.add(candidate);
      return candidate;
    }
  }
  let suffix = index + 1;
  let generated = `${fallbackPrefix}${suffix}`;
  while (usedIds.has(generated)) {
    suffix += 1;
    generated = `${fallbackPrefix}${suffix}`;
  }
  usedIds.add(generated);
  return generated;
}

export function normalizeAskUserArgs(rawArgs: unknown): unknown {
  if (!isPlainRecord(rawArgs)) return rawArgs;
  if (!Array.isArray(rawArgs.questions)) {
    return { questions: rawArgs.questions };
  }

  const usedQuestionIds = new Set<string>();
  const normalizedQuestions = rawArgs.questions.map((rawQuestion, qIndex) => {
    if (!isPlainRecord(rawQuestion)) return rawQuestion;

    const id = normalizeClarificationId(rawQuestion.id, "q", qIndex, usedQuestionIds);
    const prompt =
      firstNonEmptyString(
        rawQuestion.prompt,
        rawQuestion.question,
        rawQuestion.text,
        rawQuestion.title,
      ) ?? (typeof rawQuestion.prompt === "string" ? rawQuestion.prompt : "");

    let options: unknown = rawQuestion.options;
    if (Array.isArray(rawQuestion.options)) {
      const usedOptionIds = new Set<string>();
      options = rawQuestion.options.map((rawOption, oIndex) => {
        if (typeof rawOption === "string") {
          const label = rawOption.trim();
          const optId = normalizeClarificationId(undefined, "opt_", oIndex, usedOptionIds);
          return {
            id: optId,
            label,
            custom: CUSTOM_OPTION_LABEL_RE.test(label),
          };
        }
        if (!isPlainRecord(rawOption)) return rawOption;

        const optId = normalizeClarificationId(rawOption.id, "opt_", oIndex, usedOptionIds);
        const label =
          firstNonEmptyString(rawOption.label, rawOption.text, rawOption.title, rawOption.value) ??
          (typeof rawOption.label === "string" ? rawOption.label : "");
        const custom =
          typeof rawOption.custom === "boolean"
            ? rawOption.custom
            : CUSTOM_OPTION_LABEL_RE.test(label);
        return {
          id: optId,
          label,
          custom,
        };
      });
    }

    return {
      id,
      prompt,
      options,
      ...(typeof rawQuestion.allowCustom === "boolean"
        ? { allowCustom: rawQuestion.allowCustom }
        : {}),
    };
  });

  return { questions: normalizedQuestions };
}

function formatAskUserValidationError(
  issues: ReadonlyArray<{
    readonly path: readonly (string | number | symbol)[];
    readonly message: string;
  }>,
): string {
  const details = issues
    .slice(0, 5)
    .map((issue) => {
      const issuePath = issue.path.length > 0 ? issue.path.map(String).join(".") : "root";
      return `${issuePath}: ${issue.message}`;
    })
    .join("; ");
  return `ask_user requires 1–3 questions, each with 2–4 valid options.${details ? ` Invalid fields: ${details}.` : ""} Example: ${ASK_USER_MINIMAL_EXAMPLE}`;
}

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

const RUN_AGENTS_TOOL_DEFINITION: McpToolDefinition = {
  name: "run_agents",
  description:
    "Delegate 1 to 4 independent research sub-tasks to specialist agents (equity, macro, quant, risk) in parallel in a single call. Each specialist runs concurrently in an isolated context sharing the session evidence ledger and returns its agent_report ev_<8hex> handle and report.",
  inputSchema: {
    type: "object",
    properties: {
      tasks: {
        type: "array",
        minItems: 1,
        maxItems: MAX_RUN_AGENTS_TASKS,
        description: "1 to 4 specialist tasks to execute concurrently.",
        items: {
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
      },
    },
    required: ["tasks"],
  },
};

const BUILTIN_TOOL_NAMES = new Set([
  ...BUILTIN_TOOLS.map((tool) => tool.name),
  RUN_AGENT_TOOL_DEFINITION.name,
  RUN_AGENTS_TOOL_DEFINITION.name,
]);

const EVIDENCE_TOOL_NAMES = ["get_evidence", "list_evidence"] as const;

function usesDataRequestSlot(toolName: string): boolean {
  return (
    toolName !== "get_evidence" &&
    toolName !== "list_evidence" &&
    toolName !== "use_skill" &&
    toolName !== "run_agent" &&
    toolName !== "run_agents" &&
    toolName !== "ask_user"
  );
}

const SPECIALIST_LONGPORT_TOOLS: Readonly<Record<SpecialistRole, readonly string[]>> = {
  equity: ["longport_quote", "longport_static_info", "longport_financial_report_latest"],
  macro: ["longport_quote", "longport_candlesticks", "longport_intraday"],
  quant: ["longport_quote", "longport_candlesticks", "longport_intraday"],
  risk: [
    "longport_quote",
    "longport_financial_report_latest",
    "longport_candlesticks",
    "longport_intraday",
  ],
};

function createSpecialistToolAllowlist(role: SpecialistRole): ReadonlySet<string> {
  return new Set([
    ...getSpecialist(role).recommendedTools.filter(
      (toolName) =>
        toolName !== "run_agent" && toolName !== "run_agents" && toolName !== "use_skill",
    ),
    ...SPECIALIST_LONGPORT_TOOLS[role],
    ...EVIDENCE_TOOL_NAMES,
    ...QUANT_TOOL_DEFINITIONS.map((tool) => tool.name),
  ]);
}

function isToolAllowedForRun(run: RunContext, toolName: string): boolean {
  if (run.specialistRole && toolName.startsWith("ths_fuyao_")) {
    return false;
  }
  return run.specialistToolAllowlist?.has(toolName) ?? true;
}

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

interface RunAgentsPreviewItem {
  agent: SpecialistRole;
  status: "succeeded" | "failed";
  evidenceId?: string;
  label?: string;
  report?: string;
  summary?: string;
  durationMs?: number;
  error?: string;
}

function formatBoundedRunAgentsPayload(
  results: readonly RunAgentsPreviewItem[],
  succeededCount: number,
  failedCount: number,
  maxPreviewBytes: number,
): string {
  const full = {
    results,
    totalCount: results.length,
    succeededCount,
    failedCount,
    truncated: false,
  };
  const serialized = JSON.stringify(full);
  if (Buffer.byteLength(serialized, "utf8") <= maxPreviewBytes) {
    return serialized;
  }

  const hint = `Output truncated to <= ${maxPreviewBytes} bytes. Use get_evidence(evidenceId) to read full specialist reports.`;
  const skeletonResults = results.map((item) =>
    item.report !== undefined ? { ...item, report: "" } : { ...item },
  );
  const skeleton = {
    results: skeletonResults,
    totalCount: results.length,
    succeededCount,
    failedCount,
    truncated: true,
    hint,
  };
  const skeletonBytes = Buffer.byteLength(JSON.stringify(skeleton), "utf8");
  if (skeletonBytes <= maxPreviewBytes) {
    let maxReportLen = 0;
    for (const item of results) {
      if (item.report !== undefined && item.report.length > maxReportLen) {
        maxReportLen = item.report.length;
      }
    }
    if (maxReportLen > 0) {
      let lo = 0;
      let hi = maxReportLen;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        const candidateResults = results.map((item) =>
          item.report !== undefined ? { ...item, report: trimSafeSlice(item.report, mid) } : item,
        );
        const candidate = JSON.stringify({
          results: candidateResults,
          totalCount: results.length,
          succeededCount,
          failedCount,
          truncated: true,
          hint,
        });
        if (Buffer.byteLength(candidate, "utf8") <= maxPreviewBytes) {
          lo = mid;
        } else {
          hi = mid - 1;
        }
      }
      const boundedResults = results.map((item) =>
        item.report !== undefined ? { ...item, report: trimSafeSlice(item.report, lo) } : item,
      );
      return JSON.stringify({
        results: boundedResults,
        totalCount: results.length,
        succeededCount,
        failedCount,
        truncated: true,
        hint,
      });
    }
    return JSON.stringify(skeleton);
  }

  const minimal = JSON.stringify({
    results: results.map((item) => ({
      agent: item.agent,
      status: item.status,
      ...(item.evidenceId !== undefined ? { evidenceId: item.evidenceId } : {}),
      ...(item.error !== undefined ? { error: sliceUtf8ToMaxBytes(item.error, 120) } : {}),
    })),
    totalCount: results.length,
    succeededCount,
    failedCount,
    truncated: true,
    hint: "Use get_evidence(evidenceId) to read full specialist reports.",
  });
  return sliceUtf8ToMaxBytes(minimal, maxPreviewBytes);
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
  private readonly sharedConcurrencyControllers = new WeakMap<
    object,
    DataRequestConcurrencyController
  >();
  private readonly toolDedupCache = new Map<
    string,
    { execution: InternalToolExecution; expiresAt: number }
  >();
  private readonly toolDedupInFlight = new Map<string, Promise<InternalToolExecution>>();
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
    const concurrencyKey = options?.sharedBudget ?? {};
    const dataRequestConcurrency =
      this.sharedConcurrencyControllers.get(concurrencyKey) ??
      new DataRequestConcurrencyController(DEFAULT_MAX_DATA_REQUESTS);
    this.sharedConcurrencyControllers.set(concurrencyKey, dataRequestConcurrency);
    this.runs.set(runId, {
      runId,
      sessionId,
      ...(options?.turnId !== undefined ? { turnId: options.turnId } : {}),
      generation: options?.generation ?? 0,
      lifecycle: "active",
      catalogOnly: options?.catalogOnly ?? false,
      terminalReadOnly: options?.terminalReadOnly ?? false,
      terminalNoTools: options?.terminalNoTools ?? false,
      allowDelegation: options?.allowDelegation ?? true,
      allowClarification: options?.allowClarification ?? true,
      ...(options?.specialistRole !== undefined
        ? {
            specialistRole: options.specialistRole,
            specialistToolAllowlist: createSpecialistToolAllowlist(options.specialistRole),
          }
        : {}),
      toolsListed: false,
      clarificationAsked: false,
      toolCallCount: 0,
      maxToolCalls: options?.maxToolCalls ?? this.defaultMaxToolCalls,
      ...(options?.sharedBudget !== undefined ? { sharedBudget: options.sharedBudget } : {}),
      dataRequestConcurrency,
      consecutiveQuantFailures: new Map<string, number>(),
    });
    return runId;
  }

  /** Unregisters a `runId`, invalidating its `/mcp/:runId` capability URL immediately. */
  unregisterRun(runId: string): boolean {
    const run = this.runs.get(runId);
    if (run === undefined) return false;
    run.lifecycle = "expired";
    run.dataRequestConcurrency.cancel(
      runId,
      new RunLifecycleError(
        "RUN_EXPIRED",
        "MCP run expired while waiting for a data request slot.",
      ),
    );
    return this.runs.delete(runId);
  }

  /** Switches one live run to evidence-only mode without changing its lifecycle. */
  setRunTerminalReadOnly(runId: string): boolean {
    const run = this.runs.get(runId);
    if (run === undefined || run.lifecycle !== "active") return false;
    run.terminalReadOnly = true;
    return true;
  }

  cancelRun(runId: string): boolean {
    const run = this.runs.get(runId);
    if (run === undefined) return false;
    run.lifecycle = "cancelled";
    run.dataRequestConcurrency.cancel(
      runId,
      new RunLifecycleError(
        "RUN_CANCELLED",
        "MCP run was cancelled while waiting for a data request slot.",
      ),
    );
    return true;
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
      if (run.terminalNoTools) {
        run.toolsListed = true;
        return { tools: [] };
      }
      if (run.terminalReadOnly) {
        run.toolsListed = true;
        return {
          tools: BUILTIN_TOOLS.filter((tool) =>
            EVIDENCE_TOOL_NAMES.includes(tool.name as (typeof EVIDENCE_TOOL_NAMES)[number]),
          ).map((tool) => ({ ...tool })),
        };
      }
      const tools: Array<Record<string, unknown>> = BUILTIN_TOOLS.filter((tool) =>
        isToolAllowedForRun(run, tool.name),
      ).map((tool) => ({ ...tool }));
      if (
        !run.specialistRole &&
        run.allowClarification &&
        isToolAllowedForRun(run, ASK_USER_TOOL_DEFINITION.name)
      ) {
        tools.push({ ...ASK_USER_TOOL_DEFINITION });
      }
      if (run.allowDelegation && isToolAllowedForRun(run, RUN_AGENT_TOOL_DEFINITION.name)) {
        tools.push({ ...RUN_AGENT_TOOL_DEFINITION });
      }
      if (run.allowDelegation && isToolAllowedForRun(run, RUN_AGENTS_TOOL_DEFINITION.name)) {
        tools.push({ ...RUN_AGENTS_TOOL_DEFINITION });
      }
      for (const proxy of this.proxies) {
        try {
          const proxyTools = await proxy.listAllowedTools();
          tools.push(...proxyTools.filter((tool) => isToolAllowedForRun(run, tool.name)));
        } catch {
          // An optional directory cannot disable the built-in tools.
        }
      }
      if (this.options.longport) {
        const longportTools = await this.options.longport.listTools();
        tools.push(...longportTools.filter((tool) => isToolAllowedForRun(run, tool.name)));
      }
      if (this.options.fuyao) {
        const fuyaoTools = await this.options.fuyao.listTools();
        tools.push(...fuyaoTools.filter((tool) => isToolAllowedForRun(run, tool.name)));
      }
      run.toolsListed = true;
      return { tools };
    });

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const toolName = request.params.name;
      if (run.catalogOnly) {
        if (toolName === ASK_USER_TOOL_DEFINITION.name) {
          return textResult(
            {
              error: "ask_user is not available to catalog probes.",
              code: "TOOL_NOT_ALLOWED",
              toolName,
            },
            true,
          );
        }
        return textResult({ error: "Catalog probe forbids tools/call" }, true);
      }
      // Independent of the secret MCP run URL and the quota counter (including rejected attempts).
      const callId = randomUUID();
      const rawArgs = isPlainRecord(request.params.arguments) ? request.params.arguments : {};
      const lifecycle = this.getRunLifecycleError(run);
      if (lifecycle !== undefined) {
        return this.lifecycleFailure(run, toolName, callId, lifecycle);
      }

      if (run.terminalNoTools) {
        const message = "No tools are available in the terminal wrap-up phase.";
        this.options.onToolCalled?.({
          runId: run.runId,
          sessionId: run.sessionId,
          ...(run.turnId !== undefined ? { turnId: run.turnId } : {}),
          toolName,
          callId,
          callCount: run.toolCallCount,
          status: "failed",
          error: message,
          errorCode: "TOOL_NOT_ALLOWED",
        });
        return textResult({ error: message, code: "TOOL_NOT_ALLOWED", toolName }, true);
      }

      if (
        run.terminalReadOnly &&
        !EVIDENCE_TOOL_NAMES.includes(toolName as (typeof EVIDENCE_TOOL_NAMES)[number])
      ) {
        const message = `Tool "${toolName}" is not allowed in terminal read-only mode.`;
        this.options.onToolCalled?.({
          runId: run.runId,
          sessionId: run.sessionId,
          ...(run.turnId !== undefined ? { turnId: run.turnId } : {}),
          toolName,
          callCount: run.toolCallCount,
          callId,
          status: "failed",
          error: message,
          errorCode: "TOOL_NOT_ALLOWED",
        });
        return textResult({ error: message, code: "TOOL_NOT_ALLOWED", toolName }, true);
      }

      if (!isToolAllowedForRun(run, toolName)) {
        const message = `Tool "${toolName}" is not allowed for specialist role "${run.specialistRole}".`;
        this.options.onToolCalled?.({
          runId: run.runId,
          sessionId: run.sessionId,
          ...(run.turnId !== undefined ? { turnId: run.turnId } : {}),
          toolName,
          callCount: run.toolCallCount,
          callId,
          status: "failed",
          error: message,
          errorCode: "TOOL_NOT_ALLOWED",
        });
        return textResult({ error: message, code: "TOOL_NOT_ALLOWED", toolName }, true);
      }

      if (toolName === ASK_USER_TOOL_DEFINITION.name) {
        const request = askUserRequestSchema.safeParse(normalizeAskUserArgs(rawArgs));
        if (!request.success) {
          return textResult(
            {
              error: formatAskUserValidationError(request.error.issues),
              code: "INVALID_ARGUMENTS",
            },
            true,
          );
        }
        if (
          run.specialistRole ||
          run.catalogOnly ||
          run.terminalNoTools ||
          run.terminalReadOnly ||
          !run.allowClarification
        ) {
          return textResult(
            {
              error: "ask_user is available only to the main research run.",
              code: "TOOL_NOT_ALLOWED",
              toolName,
            },
            true,
          );
        }
        if (run.clarificationAsked) {
          return textResult(
            {
              error: "ask_user may be called at most once per run.",
              code: "CLARIFICATION_ALREADY_ASKED",
              toolName,
            },
            true,
          );
        }
      }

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
          errorCode: "LOCAL_RUNTIME_ERROR",
        });
        return textResult(
          {
            errorCode: "LOCAL_RUNTIME_ERROR",
            error: limitMessage,
          },
          true,
        );
      }

      if (run.sharedBudget !== undefined && run.sharedBudget.used >= run.sharedBudget.limit) {
        const limitMessage = `Shared tool call budget exceeded (${run.sharedBudget.limit} calls max).`;
        this.options.onToolCalled?.({
          runId: run.runId,
          sessionId: run.sessionId,
          ...(run.turnId !== undefined ? { turnId: run.turnId } : {}),
          toolName,
          callCount: run.toolCallCount,
          callId,
          status: "failed",
          error: limitMessage,
          errorCode: "TOOL_BUDGET_EXCEEDED",
        });
        return textResult(
          {
            errorCode: "TOOL_BUDGET_EXCEEDED",
            error: limitMessage,
          },
          true,
        );
      }

      if (
        run.sharedBudget?.softLimit !== undefined &&
        run.sharedBudget.softLimit > 0 &&
        run.sharedBudget.used >= run.sharedBudget.softLimit &&
        !EVIDENCE_TOOL_NAMES.includes(toolName as (typeof EVIDENCE_TOOL_NAMES)[number])
      ) {
        const limitMessage = `Shared tool call soft limit reached (${run.sharedBudget.softLimit} calls). Only evidence reads are allowed.`;
        this.options.onToolCalled?.({
          runId: run.runId,
          sessionId: run.sessionId,
          ...(run.turnId !== undefined ? { turnId: run.turnId } : {}),
          toolName,
          callCount: run.toolCallCount,
          callId,
          status: "failed",
          error: limitMessage,
          errorCode: "TOOL_BUDGET_SOFT_LIMIT",
        });
        return textResult(
          {
            errorCode: "TOOL_BUDGET_SOFT_LIMIT",
            error: limitMessage,
          },
          true,
        );
      }

      let releaseDataRequest: (() => void) | undefined;
      if (usesDataRequestSlot(toolName)) {
        try {
          releaseDataRequest = await run.dataRequestConcurrency.acquire(run.runId);
        } catch (error) {
          if (error instanceof RunLifecycleError) {
            return this.lifecycleFailure(run, toolName, callId, error);
          }
          throw error;
        }
      }

      try {
        const queuedLifecycle = this.getRunLifecycleError(run);
        if (queuedLifecycle !== undefined) {
          return this.lifecycleFailure(run, toolName, callId, queuedLifecycle);
        }

        if (run.toolCallCount >= run.maxToolCalls) {
          return textResult(
            { errorCode: "LOCAL_RUNTIME_ERROR", error: "Tool call limit exceeded." },
            true,
          );
        }
        if (run.sharedBudget !== undefined && run.sharedBudget.used >= run.sharedBudget.limit) {
          return textResult(
            { errorCode: "TOOL_BUDGET_EXCEEDED", error: "Shared tool call budget exceeded." },
            true,
          );
        }
        if (
          run.sharedBudget?.softLimit !== undefined &&
          run.sharedBudget.softLimit > 0 &&
          run.sharedBudget.used >= run.sharedBudget.softLimit &&
          !EVIDENCE_TOOL_NAMES.includes(toolName as (typeof EVIDENCE_TOOL_NAMES)[number])
        ) {
          return textResult(
            { errorCode: "TOOL_BUDGET_SOFT_LIMIT", error: "Shared tool call soft limit reached." },
            true,
          );
        }

        if (run.sharedBudget !== undefined) run.sharedBudget.used += 1;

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

        let execution: InternalToolExecution;
        try {
          execution = await this.dispatchToolCall(run, toolName, rawArgs);
        } catch (error) {
          if (!(error instanceof RunLifecycleError)) throw error;
          return this.lifecycleFailure(run, toolName, callId, error);
        }

        const completedLifecycle = this.getRunLifecycleError(run);
        if (completedLifecycle !== undefined) {
          return this.lifecycleFailure(run, toolName, callId, completedLifecycle);
        }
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
          ...(execution.failed ? { errorCode: execution.errorCode ?? "LOCAL_RUNTIME_ERROR" } : {}),
        });

        return execution.result;
      } finally {
        releaseDataRequest?.();
      }
    });

    return server;
  }

  private getRunLifecycleError(run: RunContext): RunLifecycleError | undefined {
    const registered = this.runs.get(run.runId);
    if (registered !== run || run.lifecycle !== "active") {
      return new RunLifecycleError(
        run.lifecycle === "cancelled" ? "RUN_CANCELLED" : "RUN_EXPIRED",
        run.lifecycle === "cancelled"
          ? "MCP run was cancelled before the provider completed."
          : "MCP run expired before the provider completed.",
      );
    }
    return undefined;
  }

  private lifecycleFailure(
    run: RunContext,
    toolName: string,
    callId: string,
    error: RunLifecycleError,
  ): ToolCallTextResult {
    const message = error.message;
    this.options.onToolCalled?.({
      runId: run.runId,
      sessionId: run.sessionId,
      ...(run.turnId !== undefined ? { turnId: run.turnId } : {}),
      toolName,
      callCount: run.toolCallCount,
      callId,
      status: "failed",
      error: message,
      errorCode: error.errorCode,
    });
    return textResult({ error: message, errorCode: error.errorCode }, true);
  }

  private currentTimeMs(): number {
    const parsed = Date.parse(this.now());
    return Number.isFinite(parsed) ? parsed : Date.now();
  }

  private async dispatchToolCall(
    run: RunContext,
    toolName: string,
    rawArgs: Record<string, unknown>,
  ): Promise<InternalToolExecution> {
    if (!DEDUP_CACHEABLE_TOOLS.has(toolName)) {
      return await this.executeDispatchToolCall(run, toolName, rawArgs);
    }

    const cacheKey = `${run.sessionId}\0${toolName}\0${canonicalArgsJson(rawArgs)}`;
    const nowMs = this.currentTimeMs();
    const cached = this.toolDedupCache.get(cacheKey);
    if (cached) {
      if (
        nowMs < cached.expiresAt &&
        cached.execution.evidenceId &&
        this.options.repository.getEvidence(run.sessionId, cached.execution.evidenceId)
      ) {
        return cached.execution;
      }
      this.toolDedupCache.delete(cacheKey);
    }

    const inFlight = this.toolDedupInFlight.get(cacheKey);
    if (inFlight) {
      try {
        const shared = await inFlight;
        if (
          !shared.failed &&
          shared.evidenceId &&
          this.options.repository.getEvidence(run.sessionId, shared.evidenceId)
        ) {
          return shared;
        }
      } catch {
        // Fall through to independent execution if the leader failed or was cancelled.
      }
    }

    const executionPromise = this.executeDispatchToolCall(run, toolName, rawArgs);
    this.toolDedupInFlight.set(cacheKey, executionPromise);
    try {
      const execution = await executionPromise;
      if (!execution.failed && execution.evidenceId) {
        if (this.toolDedupCache.size >= MAX_TOOL_DEDUP_ENTRIES) {
          const oldestKey = this.toolDedupCache.keys().next().value;
          if (oldestKey !== undefined) {
            this.toolDedupCache.delete(oldestKey);
          }
        }
        this.toolDedupCache.set(cacheKey, {
          execution,
          expiresAt: this.currentTimeMs() + TOOL_DEDUP_TTL_MS,
        });
      }
      return execution;
    } finally {
      if (this.toolDedupInFlight.get(cacheKey) === executionPromise) {
        this.toolDedupInFlight.delete(cacheKey);
      }
    }
  }

  private async executeDispatchToolCall(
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
      case "yahoo_profile":
        return await this.handleYahooSummary(run, rawArgs, "profile");
      case "yahoo_estimates":
        return await this.handleYahooSummary(run, rawArgs, "estimates");
      case "yahoo_find_instrument":
      case "yahoo_news":
        return await this.handleYahooSearch(run, toolName, rawArgs);
      case "yahoo_corporate_actions":
        return await this.handleYahooCorporateActions(run, rawArgs);
      case "yahoo_ownership":
        return await this.handleYahooSummary(run, rawArgs, "ownership");
      case "yahoo_comps":
        return await this.handleYahooComps(run, rawArgs);
      case "eastmoney_fund_flow":
        return await this.handleEastmoneyFundFlow(run, rawArgs);
      case "cn_hk_fundamentals":
        return await this.handleCnHkFundamentals(run, rawArgs);
      case "cn_hk_announcements":
        return await this.handleCnHkAnnouncements(run, rawArgs);
      case "markets":
        return await this.handleMarkets(run, rawArgs);
      case "prediction_markets":
        return await this.handlePredictionMarkets(run, rawArgs);
      case "macro_series":
        return await this.handleMacroSeries(run, rawArgs);
      case "sec_statements":
        return await this.handleSecStatements(run, rawArgs);
      case "screen":
        return await this.handleScreen(run, rawArgs);
      case "use_skill":
        return this.handleUseSkill(rawArgs);
      case "run_agent":
        return await this.handleRunAgent(run, rawArgs);
      case "run_agents":
        return await this.handleRunAgents(run, rawArgs);
      case "ask_user":
        return this.handleAskUser(run, rawArgs);
      case "get_evidence":
        return this.handleGetEvidence(run, rawArgs);
      case "list_evidence":
        return this.handleListEvidence(run);
      default:
        return await this.handlePassthroughOrUnknown(run, toolName, rawArgs);
    }
  }

  private async handleAskUser(
    run: RunContext,
    rawArgs: Record<string, unknown>,
  ): Promise<InternalToolExecution> {
    const request = askUserRequestSchema.safeParse(normalizeAskUserArgs(rawArgs));
    if (!request.success) {
      return {
        result: textResult(
          {
            error: formatAskUserValidationError(request.error.issues),
            code: "INVALID_ARGUMENTS",
          },
          true,
        ),
        failed: true,
        errorMessage: "Invalid ask_user request",
      };
    }
    if (run.turnId === undefined) {
      return {
        result: textResult({ error: "ask_user requires a research turnId." }, true),
        failed: true,
        errorMessage: "Missing research turnId",
      };
    }
    if (run.clarificationAsked) {
      return {
        result: textResult({ error: "ask_user may be called at most once per run." }, true),
        failed: true,
        errorMessage: "Clarification already requested",
      };
    }

    const createdAt = this.now();
    const expiresAt = new Date(this.currentTimeMs() + 30 * 60 * 1000).toISOString();
    const set: ClarificationSet = {
      sessionId: run.sessionId,
      turnId: run.turnId,
      questions: request.data.questions,
      createdAt,
      expiresAt,
    };
    run.clarificationAsked = true;
    try {
      this.options.repository.createClarificationSet(set);
      await this.options.onClarificationAsked?.(set);
    } catch (error) {
      run.clarificationAsked = false;
      return {
        result: textResult(
          {
            error:
              error instanceof Error ? error.message : "Failed to create clarification request.",
            code: "CLARIFICATION_PERSISTENCE_FAILED",
          },
          true,
        ),
        failed: true,
        errorMessage: "Failed to create clarification request",
        errorCode: "LOCAL_RUNTIME_ERROR",
      };
    }

    return {
      result: textResult({
        status: "CLARIFICATION_REQUIRED",
        turnId: run.turnId,
        questionCount: set.questions.length,
      }),
      failed: false,
    };
  }

  private recordAndFormatDataTool(
    run: RunContext,
    toolName: string,
    source: string,
    title: string,
    payload: unknown,
    fallbackUrl?: string | null,
    coverageGapId?: string,
  ): InternalToolExecution {
    const lifecycle = this.getRunLifecycleError(run);
    if (lifecycle !== undefined) throw lifecycle;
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
        ...(coverageGapId ? { coverageGapId } : {}),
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
    pagination?: { nextAfter: string | null },
    partial = false,
  ): InternalToolExecution {
    const lifecycle = this.getRunLifecycleError(run);
    if (lifecycle !== undefined) throw lifecycle;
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
      ...(partial ? { partial: true } : {}),
      ...(status !== undefined ? { status } : {}),
      asOf: timestamp,
      ...pagination,
    };

    const record = this.options.repository.recordEvidence({
      sessionId: run.sessionId,
      kind: "data_gap",
      source,
      title: `${toolName} data gap`,
      asOf: timestamp,
      summary: partial
        ? `${toolName} partial coverage: ${message}`
        : `${toolName} failed: ${message}`,
      rawPayload,
      createdAt: timestamp,
    });
    this.options.onEvidenceRecorded?.(record);
    if (!partial) {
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
    }

    const { text } = formatBoundedEnvelope(
      {
        evidenceId: record.evidenceId,
        kind: "data_gap",
        errorCode: "DATA_SOURCE_ERROR",
        source: record.source,
        asOf: record.asOf,
        error: message,
        guidance,
        ...(partial ? { partial: true } : {}),
        ...pagination,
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
      errorCode: "DATA_SOURCE_ERROR",
    };
  }

  private async handleYahooComps(
    run: RunContext,
    rawArgs: Record<string, unknown>,
  ): Promise<InternalToolExecution> {
    const request = compsRequest(rawArgs.ticker, rawArgs.peers);
    if (!request)
      return {
        result: textResult(
          { error: "Provide a valid target ticker and 3–8 distinct non-target peers" },
          true,
        ),
        failed: true,
        errorMessage: "Invalid comparable company request",
      };
    const tool = "yahoo_comps";
    const source = "yahoo:comps";
    const payload = await fetchYahooComps(request, this.options.yahooSummaryOptions);
    const target = payload.samples[0];
    const hasTarget =
      target?.profile?.quoteType === "EQUITY" &&
      payload.metrics.some((metric) => metric.target.value !== null);
    const hasMaterialGap =
      !hasTarget ||
      payload.samples.some((sample) => sample.failure !== null) ||
      payload.metrics.some(
        (metric) => metric.target.value === null || metric.validPeerCount === 0,
      ) ||
      payload.coverage.missing.some(
        (item) => item !== "observedAt" && item !== "exactMultipleReportingPeriodsAndMethodology",
      );
    const gap = hasMaterialGap
      ? this.recordDataGap(
          run,
          tool,
          source,
          {
            ticker: request.ticker,
            peers: request.peers,
            missing: payload.coverage.missing,
            failures: payload.samples
              .filter((sample) => sample.failure)
              .map(({ ticker, failure, httpStatus }) => ({ ticker, failure, httpStatus })),
          },
          new DataSourceError({
            source: "yahoo",
            message: hasTarget
              ? "Yahoo Finance 可比估值存在覆盖或口径缺口。"
              : "Yahoo Finance 目标标的无有效可比估值。",
            guidance: "请核对标的、币种、财期及有效样本；缺失时披露限制。",
          }),
          undefined,
          hasTarget,
        )
      : undefined;
    if (!hasTarget) return gap as InternalToolExecution;
    return this.recordAndFormatDataTool(
      run,
      tool,
      source,
      yahooCompsTitle(request.ticker),
      { ...payload, ...(gap?.evidenceId ? { coverageGapId: gap.evidenceId } : {}) },
      undefined,
      gap?.evidenceId,
    );
  }

  private async handleMarkets(
    run: RunContext,
    rawArgs: Record<string, unknown>,
  ): Promise<InternalToolExecution> {
    const tool = "markets";
    const source = "yahoo:markets";
    const preset = rawArgs.preset;
    const symbols = rawArgs.symbols;
    const screener = rawArgs.screener;
    const limit = rawArgs.limit;
    const normalizedSymbols = Array.isArray(symbols)
      ? symbols.map((symbol) => (typeof symbol === "string" ? symbol.trim().toUpperCase() : null))
      : null;
    const validPreset =
      preset === undefined ||
      (typeof preset === "string" && (MARKET_PRESET_NAMES as readonly string[]).includes(preset));
    const validLimit =
      limit === undefined ||
      (typeof limit === "number" && Number.isInteger(limit) && limit >= 1 && limit <= 50);
    const validSymbols =
      normalizedSymbols !== null &&
      normalizedSymbols.length <= 50 &&
      normalizedSymbols.every((symbol) => symbol !== null && MARKET_SYMBOL_RE.test(symbol));
    const validScreener =
      screener === undefined ||
      (typeof screener === "string" && screener.length >= 1 && screener.length <= 40);
    if ((symbols !== undefined && !validSymbols) || !validPreset || !validScreener || !validLimit) {
      return {
        result: textResult({ error: "Invalid markets arguments", code: "INVALID_ARGUMENTS" }, true),
        failed: true,
        errorMessage: "Invalid markets arguments",
      };
    }
    try {
      const provider =
        this.options.providers?.marketView ??
        ((options?: MarketViewOptions): Promise<unknown> => fetchYahooMarketView(options));
      const marketOptions: MarketViewOptions = {
        ...(normalizedSymbols ? { symbols: [...new Set(normalizedSymbols)] as string[] } : {}),
        ...(typeof preset === "string" ? { preset: preset as MarketPreset } : {}),
        ...(typeof screener === "string" ? { screener } : {}),
        ...(typeof limit === "number" ? { limit } : {}),
        ...this.options.yahooProviderOptions,
      };
      const payload = await provider(marketOptions);
      const result = payload as MarketViewResult;
      let gapId: string | undefined;
      if (result.coverage?.missingSymbols?.length) {
        const gap = this.recordDataGap(
          run,
          tool,
          source,
          rawArgs,
          new DataSourceError({
            source: "yahoo",
            message: `Yahoo 未返回 ${result.coverage.missingSymbols.length} 个市场样本。`,
            guidance: "市场结果为部分覆盖，请按 missingSymbols 解释样本范围。",
          }),
          undefined,
          true,
        );
        gapId = gap.evidenceId;
      }
      return this.recordAndFormatDataTool(
        run,
        tool,
        source,
        "Yahoo Finance Market View",
        { ...result, ...(gapId ? { coverageGapId: gapId } : {}) },
        undefined,
        gapId,
      );
    } catch (error) {
      return this.recordDataGap(run, tool, source, rawArgs, error);
    }
  }

  private async handleMacroSeries(
    run: RunContext,
    rawArgs: Record<string, unknown>,
  ): Promise<InternalToolExecution> {
    const tool = "macro_series";
    const source = "macro:series";
    const seriesId = rawArgs.seriesId;
    const startYear = rawArgs.startYear;
    const endYear = rawArgs.endYear;
    const limit = rawArgs.limit;
    const validYear = (value: unknown) =>
      value === undefined ||
      (typeof value === "number" && Number.isInteger(value) && value >= 1900 && value <= 9999);
    const validSeriesId =
      typeof seriesId === "string" &&
      (ALL_MACRO_SERIES_IDS as readonly string[]).includes(seriesId.trim());
    const validLimit =
      limit === undefined ||
      (typeof limit === "number" && Number.isInteger(limit) && limit >= 1 && limit <= 366);
    if (
      !validSeriesId ||
      !validYear(startYear) ||
      !validYear(endYear) ||
      (typeof startYear === "number" && typeof endYear === "number" && startYear > endYear) ||
      !validLimit
    ) {
      return {
        result: textResult(
          { error: "Invalid macro_series arguments", code: "INVALID_ARGUMENTS" },
          true,
        ),
        failed: true,
        errorMessage: "Invalid macro_series arguments",
      };
    }
    try {
      const provider =
        this.options.providers?.macroSeries ??
        ((options: MacroSeriesOptions): Promise<MacroSeriesResult> => fetchMacroSeries(options));
      const payload = await provider({
        seriesId: seriesId.trim(),
        ...(typeof rawArgs.startYear === "number" ? { startYear: rawArgs.startYear } : {}),
        ...(typeof rawArgs.endYear === "number" ? { endYear: rawArgs.endYear } : {}),
        ...(typeof rawArgs.limit === "number" ? { limit: rawArgs.limit } : {}),
      });
      const result = payload as MacroSeriesResult;
      if (!result.periods?.length) {
        return this.recordDataGap(
          run,
          tool,
          source,
          rawArgs,
          new DataSourceError({
            source: result.source,
            message: `宏观序列 ${seriesId} 无有效观测。`,
            guidance: "请检查序列 ID 或公开数据源覆盖。",
          }),
        );
      }
      return this.recordAndFormatDataTool(
        run,
        tool,
        source,
        `Macro Series: ${seriesId.trim()}`,
        result,
      );
    } catch (error) {
      return this.recordDataGap(run, tool, source, rawArgs, error);
    }
  }

  private async handleSecStatements(
    run: RunContext,
    rawArgs: Record<string, unknown>,
  ): Promise<InternalToolExecution> {
    const tool = "sec_statements";
    const source = "sec:statements";
    const rawTicker = typeof rawArgs.ticker === "string" ? rawArgs.ticker.trim().toUpperCase() : "";
    const statement = rawArgs.statement ?? "all";
    const period = rawArgs.period ?? "annual";
    const limit = rawArgs.limit ?? 3;

    const validTicker = /^[A-Z][A-Z0-9.\-]{0,11}$/.test(rawTicker);
    const validStatement =
      typeof statement === "string" &&
      (SEC_STATEMENT_TYPES as readonly string[]).includes(statement);
    const validPeriod =
      typeof period === "string" && (SEC_PERIOD_TYPES as readonly string[]).includes(period);
    const validLimit =
      typeof limit === "number" && Number.isInteger(limit) && limit >= 1 && limit <= 3;

    if (!validTicker || !validStatement || !validPeriod || !validLimit) {
      return {
        result: textResult(
          { error: "Invalid sec_statements arguments", code: "INVALID_ARGUMENTS" },
          true,
        ),
        failed: true,
        errorMessage: "Invalid sec_statements arguments",
      };
    }

    try {
      const provider =
        this.options.providers?.secStatements ??
        ((options: SecStatementsOptions): Promise<SecStatementsResult> =>
          fetchSecStatements(options));
      const payload = await provider({
        ticker: rawTicker,
        statement: statement as SecStatementType,
        period: period as SecPeriodType,
        limit,
        now: this.now,
      });
      const result = payload as SecStatementsResult;
      if (!result.periods?.length) {
        return this.recordDataGap(
          run,
          tool,
          source,
          rawArgs,
          new DataSourceError({
            source: "sec:edgar",
            message: `SEC EDGAR 未返回 ${rawTicker} 的 ${period} ${statement} 财报数据。`,
            guidance: "请确认该标的为美股 SEC 申报主体，或尝试切换年报/季报口径。",
          }),
        );
      }
      return this.recordAndFormatDataTool(
        run,
        tool,
        source,
        `SEC Financial Statements: ${rawTicker} (${period})`,
        result,
      );
    } catch (error) {
      return this.recordDataGap(run, tool, source, rawArgs, error);
    }
  }

  private async handlePredictionMarkets(
    run: RunContext,
    rawArgs: Record<string, unknown>,
  ): Promise<InternalToolExecution> {
    const tool = "prediction_markets";
    const source = "polymarket:prediction_markets";
    const query = typeof rawArgs.query === "string" ? rawArgs.query.trim() : "";
    const limit = rawArgs.limit;
    const offset = rawArgs.offset;
    if (
      query.length < 2 ||
      query.length > 100 ||
      (limit !== undefined &&
        (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 20)) ||
      (offset !== undefined &&
        (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0 || offset > 10_000))
    ) {
      return {
        result: textResult(
          { error: "Invalid prediction_markets arguments", code: "INVALID_ARGUMENTS" },
          true,
        ),
        failed: true,
        errorMessage: "Invalid prediction_markets arguments",
      };
    }
    try {
      const provider =
        this.options.providers?.predictionMarkets ??
        ((options: PredictionMarketSearchOptions): Promise<unknown> =>
          fetchPolymarketPredictionMarkets(options));
      const payload = (await provider({
        query,
        ...(typeof limit === "number" ? { limit } : {}),
        ...(typeof offset === "number" ? { offset } : {}),
      })) as PredictionMarketSearchResult;
      if (!Array.isArray(payload.markets) || payload.markets.length === 0) {
        return this.recordDataGap(
          run,
          tool,
          source,
          rawArgs,
          new DataSourceError({
            source: "polymarket",
            message: "Polymarket returned no readable open markets.",
            guidance: "Try another query or disclose the public prediction-market coverage gap.",
          }),
        );
      }
      let coverageGapId: string | undefined;
      const coverage = payload.coverage;
      if (coverage && (coverage.dropped > 0 || coverage.gaps?.length > 0)) {
        const gap = this.recordDataGap(
          run,
          tool,
          source,
          rawArgs,
          new DataSourceError({
            source: "polymarket",
            message: "Polymarket returned partial prediction-market coverage.",
            guidance: "Use coverage.gaps and coverage.dropped when interpreting the open markets.",
          }),
          coverage.page?.nextOffset === null || coverage.page?.nextOffset === undefined
            ? undefined
            : { nextAfter: String(coverage.page.nextOffset) },
          true,
        );
        coverageGapId = gap.evidenceId;
      }
      return this.recordAndFormatDataTool(
        run,
        tool,
        source,
        `Polymarket Prediction Markets: ${query}`,
        { ...payload, ...(coverageGapId ? { coverageGapId } : {}) },
        undefined,
        coverageGapId,
      );
    } catch (error) {
      return this.recordDataGap(run, tool, source, rawArgs, error);
    }
  }

  private async handleScreen(
    run: RunContext,
    rawArgs: Record<string, unknown>,
  ): Promise<InternalToolExecution> {
    const rawIds = rawArgs.evidenceIds ?? rawArgs.evidence;
    const metric = typeof rawArgs.metric === "string" ? rawArgs.metric.trim() : "";
    if (!Array.isArray(rawIds) || rawIds.length === 0 || !metric) {
      return {
        result: textResult(
          { error: "screen requires evidenceIds and metric", code: "INVALID_ARGUMENTS" },
          true,
        ),
        failed: true,
        errorMessage: "Invalid screen arguments",
      };
    }
    const evidenceIds = [
      ...new Set(
        rawIds.filter((id): id is string => typeof id === "string" && EVIDENCE_ID_RE.test(id)),
      ),
    ];
    if (evidenceIds.length !== rawIds.length || evidenceIds.length > 50) {
      return {
        result: textResult(
          {
            error: "screen evidenceIds must be up to 50 ev_<8hex> IDs",
            code: "INVALID_EVIDENCE_ID",
          },
          true,
        ),
        failed: true,
        errorMessage: "Invalid screen evidence IDs",
      };
    }
    const periodEnd = typeof rawArgs.periodEnd === "string" ? rawArgs.periodEnd : undefined;
    const priorPeriodEnd =
      typeof rawArgs.priorPeriodEnd === "string" ? rawArgs.priorPeriodEnd : undefined;
    if (
      (periodEnd !== undefined && !isDateString(periodEnd)) ||
      (priorPeriodEnd !== undefined && !isDateString(priorPeriodEnd))
    ) {
      return {
        result: textResult(
          { error: "periodEnd and priorPeriodEnd must be YYYY-MM-DD", code: "INVALID_ARGUMENTS" },
          true,
        ),
        failed: true,
        errorMessage: "Invalid screen period",
      };
    }

    const current: ScreenInputRow[] = [];
    const prior: ScreenInputRow[] = [];
    const usableEvidenceIds: string[] = [];
    const exclusions: Array<Record<string, unknown>> = [];
    let currentEnd = periodEnd;
    try {
      const candidates: Array<{
        row: ScreenInputRow;
        evidenceId: string;
        end: string;
        fiscalPeriod: unknown;
      }> = [];
      for (const evidenceId of evidenceIds) {
        const record = this.options.repository.getEvidence(run.sessionId, evidenceId);
        if (!record || record.kind !== "data" || record.source !== "longport:statements") continue;
        const payload = isPlainRecord(record.rawPayload) ? record.rawPayload : {};
        if (payload.periodType !== "annual" || !Array.isArray(payload.periods)) continue;
        const cik =
          typeof payload.cik === "string" && /^\d{10}$/.test(payload.cik) ? payload.cik : null;
        const ticker = typeof payload.ticker === "string" ? payload.ticker : null;
        if (!cik) {
          exclusions.push({ evidenceId, reason: "invalid_cik", cik: payload.cik ?? null });
          continue;
        }
        for (const period of payload.periods) {
          if (!isPlainRecord(period) || typeof period.end !== "string") continue;
          const metrics = isPlainRecord(period.metrics) ? period.metrics : {};
          const selected = isPlainRecord(metrics[metric]) ? metrics[metric] : null;
          const value =
            selected && typeof selected.value === "number" && Number.isFinite(selected.value)
              ? selected.value
              : null;
          const unit = selected && typeof selected.unit === "string" ? selected.unit : null;
          const currency = typeof period.currency === "string" ? period.currency : null;
          if (!isCurrencyCode(currency) || !isUnitString(unit)) {
            exclusions.push({
              evidenceId,
              periodEnd: period.end,
              reason: !isCurrencyCode(currency) ? "invalid_currency" : "invalid_unit",
              currency,
              unit,
            });
            continue;
          }
          const sources = selected && Array.isArray(selected.sources) ? selected.sources : [];
          const accession =
            isPlainRecord(sources[0]) && typeof sources[0].accessionNumber === "string"
              ? sources[0].accessionNumber
              : null;
          const row = {
            ciks: cik ? [cik] : [],
            name: ticker,
            symbols: ticker ? [ticker] : [],
            value,
            unit,
            unit_group: currency && unit ? `${currency}:${unit}` : null,
            period_start: typeof period.start === "string" ? period.start : null,
            period_end: period.end,
            derivation: selected && typeof selected.method === "string" ? selected.method : null,
            missing_because:
              value === null ? "metric missing or period currency/unit unconfirmed" : null,
            accession,
          };
          candidates.push({ row, evidenceId, end: period.end, fiscalPeriod: period.fiscalPeriod });
        }
      }
      if (!candidates.length)
        throw new DataSourceError({
          source: "longport:financial_report",
          message: "当前 session 没有可用于 screen 的 Longbridge annual evidence。",
          guidance: "先调用 longport_financial_report 获取年度 evidence，再传入其 evidenceId。",
        });
      currentEnd ??= candidates
        .map((item) => item.end)
        .sort()
        .at(-1);
      const currentCandidates = candidates.filter((item) => item.end === currentEnd);
      const currentPeriods = new Map<string, unknown>();
      const currentUnits = new Map<string, string>();
      for (const item of currentCandidates) {
        const cik = item.row.ciks[0];
        if (!cik || item.row.unit_group === null) continue;
        const expectedUnitGroup = currentUnits.get(cik);
        if (expectedUnitGroup !== undefined && expectedUnitGroup !== item.row.unit_group) {
          exclusions.push({
            evidenceId: item.evidenceId,
            periodEnd: item.end,
            reason: "current_currency_unit_mismatch",
            cik,
            unitGroup: item.row.unit_group,
            expectedUnitGroup,
          });
          continue;
        }
        currentUnits.set(cik, item.row.unit_group);
        currentPeriods.set(cik, item.fiscalPeriod);
        if (item.row.value !== null) current.push(item.row);
        usableEvidenceIds.push(item.evidenceId);
      }
      const targetPriorEnd =
        priorPeriodEnd ??
        candidates
          .filter((item) => item.end < (currentEnd ?? ""))
          .map((item) => item.end)
          .sort()
          .at(-1);
      if (targetPriorEnd) {
        for (const item of candidates.filter((candidate) => candidate.end === targetPriorEnd)) {
          const cik = item.row.ciks[0];
          const currentFiscalPeriod = cik ? currentPeriods.get(cik) : undefined;
          const expectedUnitGroup = cik ? currentUnits.get(cik) : undefined;
          if (!cik || currentFiscalPeriod === undefined) {
            exclusions.push({
              evidenceId: item.evidenceId,
              periodEnd: item.end,
              reason: "prior_cik_not_in_current_period",
              cik: cik ?? null,
            });
            continue;
          }
          if (expectedUnitGroup !== item.row.unit_group) {
            exclusions.push({
              evidenceId: item.evidenceId,
              periodEnd: item.end,
              reason: "prior_currency_unit_mismatch",
              cik,
              unitGroup: item.row.unit_group,
              expectedUnitGroup,
            });
            continue;
          }
          if (
            currentFiscalPeriod === item.fiscalPeriod &&
            item.row.unit_group !== null &&
            item.row.value !== null
          ) {
            prior.push(item.row);
            usableEvidenceIds.push(item.evidenceId);
          } else {
            exclusions.push({
              evidenceId: item.evidenceId,
              periodEnd: item.end,
              reason: "prior_fiscal_period_mismatch",
              cik,
            });
          }
        }
      }
      if (exclusions.length) {
        throw new DataSourceError({
          source: "longport:statements",
          message: `screen 排除了 ${exclusions.length} 条身份、币种或单位不合规的 Longbridge 行。`,
          guidance: "请提供合法 10 位 CIK，且当前/上一期使用相同 CIK、currency 和 unit。",
        });
      }
      const execution = await executeQuantTool(
        "quant_screen",
        {
          rows: current,
          ...(prior.length ? { priorRows: prior } : {}),
          rankBy: rawArgs.rankBy ?? "value",
          order: rawArgs.order ?? "desc",
          limit: rawArgs.limit ?? 20,
        },
        createRepositoryReferenceSource(this.options.repository, run.sessionId),
      );
      if (!execution.ok) {
        return {
          result: textResult({ error: execution.error, code: execution.code }, true),
          failed: true,
          errorMessage: execution.error,
        };
      }
      return this.recordComputeResult(
        run,
        execution.source,
        execution.title,
        {
          ...execution.computed,
          periodEnd: currentEnd ?? null,
          inputEvidenceIds: [...new Set(usableEvidenceIds)],
        },
        [...new Set(usableEvidenceIds)],
      );
    } catch (error) {
      return this.recordDataGap(
        run,
        "screen",
        "longport:screen",
        { ...rawArgs, ...(exclusions.length ? { exclusions } : {}) },
        error,
      );
    }
  }

  private async handleYahooSummary(
    run: RunContext,
    rawArgs: Record<string, unknown>,
    kind: YahooSummaryKind,
  ): Promise<InternalToolExecution> {
    const ticker = summaryTicker(rawArgs.ticker);
    const tool = `yahoo_${kind}`;
    const source = `yahoo:${kind}`;
    if (!ticker)
      return {
        result: textResult({ error: "Invalid Yahoo ticker" }, true),
        failed: true,
        errorMessage: "Invalid ticker",
      };
    try {
      const payload = await fetchYahooSummary(ticker, kind, this.options.yahooSummaryOptions);
      const gap = shouldRecordPartialSummaryGap(kind, payload)
        ? this.recordDataGap(
            run,
            tool,
            source,
            { ticker, missing: payload.coverage.missing },
            new DataSourceError({
              source: "yahoo",
              message: "Yahoo Finance 部分字段缺失或无效。",
              guidance: "请披露有效数据之外的覆盖缺口。",
            }),
            undefined,
            true,
          )
        : undefined;
      return this.recordAndFormatDataTool(
        run,
        tool,
        source,
        yahooSummaryTitle(ticker, kind),
        { ...payload, ...(gap?.evidenceId ? { coverageGapId: gap.evidenceId } : {}) },
        undefined,
        gap?.evidenceId,
      );
    } catch (error) {
      return this.recordDataGap(
        run,
        tool,
        source,
        error instanceof YahooSummaryNoDataError
          ? { ticker, missing: error.coverage.missing, analystCounts: error.analystCounts }
          : error instanceof YahooSummaryInvalidFieldError
            ? { ticker, invalidField: error.fieldPath, expected: error.expected }
            : { ticker },
        error instanceof DataSourceError
          ? error
          : new DataSourceError({
              source: "yahoo",
              message: "Yahoo Finance 响应处理失败。",
              guidance: "请稍后重试或检查数据源。",
            }),
      );
    }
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

    let source: QuoteDataSource | undefined;
    if (rawArgs.source !== undefined) {
      if (
        typeof rawArgs.source !== "string" ||
        !(QUOTE_DATA_SOURCES as readonly string[]).includes(rawArgs.source)
      ) {
        return {
          result: textResult(
            {
              error: `Invalid source "${String(rawArgs.source)}". Expected one of: ${QUOTE_DATA_SOURCES.join(", ")}.`,
              code: "INVALID_ARGUMENTS",
            },
            true,
          ),
          failed: true,
          errorMessage: "Invalid source",
        };
      }
      source = rawArgs.source as QuoteDataSource;
    }

    if (
      this.options.providers?.yahooQuote &&
      !this.options.providers.marketRouter &&
      (source === undefined || source === "yahoo")
    ) {
      try {
        const payload = await this.options.providers.yahooQuote(
          ticker,
          this.options.yahooProviderOptions,
        );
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

    try {
      const routed = await fetchRoutedQuote(ticker, {
        ...this.options.yahooProviderOptions,
        ...(source !== undefined ? { source } : {}),
        ...(this.options.providers?.marketRouter
          ? { providers: this.options.providers.marketRouter }
          : {}),
      });
      return this.recordAndFormatDataTool(
        run,
        "yahoo_quote",
        routed.source,
        routed.title,
        routed.quote,
      );
    } catch (error) {
      const gapSource =
        source && source !== "auto"
          ? `${source}:quote`
          : error instanceof DataSourceError && CONTROLLED_QUOTE_SOURCES.has(error.source)
            ? error.source
            : "yahoo:quote";
      return this.recordDataGap(run, "yahoo_quote", gapSource, rawArgs, error);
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

    let source: PriceHistoryDataSource | undefined;
    if (rawArgs.source !== undefined) {
      if (
        typeof rawArgs.source !== "string" ||
        !(MARKET_DATA_SOURCES as readonly string[]).includes(rawArgs.source)
      ) {
        return {
          result: textResult(
            {
              error: `Invalid source "${String(rawArgs.source)}". Expected one of: ${MARKET_DATA_SOURCES.join(", ")}.`,
              code: "INVALID_ARGUMENTS",
            },
            true,
          ),
          failed: true,
          errorMessage: "Invalid source",
        };
      }
      source = rawArgs.source as PriceHistoryDataSource;
    }

    if (
      this.options.providers?.yahooPriceHistory &&
      !this.options.providers.marketRouter &&
      (source === undefined || source === "yahoo")
    ) {
      try {
        const payload = await this.options.providers.yahooPriceHistory(ticker, {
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
        return this.recordDataGap(
          run,
          "yahoo_price_history",
          "yahoo:price_history",
          rawArgs,
          error,
        );
      }
    }

    try {
      const routed = await fetchRoutedPriceHistory(ticker, {
        ...this.options.yahooProviderOptions,
        ...(range !== undefined ? { range } : {}),
        ...(interval !== undefined ? { interval } : {}),
        ...(source !== undefined ? { source } : {}),
        ...(this.options.providers?.marketRouter
          ? { providers: this.options.providers.marketRouter }
          : {}),
      });
      return this.recordAndFormatDataTool(
        run,
        "yahoo_price_history",
        routed.source,
        routed.title,
        routed.history,
      );
    } catch (error) {
      const gapSource =
        source && source !== "auto"
          ? `${source}:price_history`
          : error instanceof DataSourceError && CONTROLLED_PRICE_HISTORY_SOURCES.has(error.source)
            ? error.source
            : "yahoo:price_history";
      return this.recordDataGap(run, "yahoo_price_history", gapSource, rawArgs, error);
    }
  }

  private async handleYahooSearch(
    run: RunContext,
    toolName: "yahoo_find_instrument" | "yahoo_news",
    rawArgs: Record<string, unknown>,
  ): Promise<InternalToolExecution> {
    const query = marketSearchQuerySchema.safeParse(rawArgs.query);
    if (!query.success) {
      return {
        result: textResult({ error: "Expected a valid query (1–80 characters)." }, true),
        failed: true,
        errorMessage: "Invalid query",
      };
    }
    if (toolName === "yahoo_news") {
      try {
        const payload = await fetchYahooNews(query.data, this.options.yahooProviderOptions);
        return this.recordAndFormatDataTool(
          run,
          toolName,
          "yahoo:news",
          "Yahoo Finance News Metadata",
          payload,
        );
      } catch (error) {
        return this.recordDataGap(run, toolName, "yahoo:news", { query: query.data }, error);
      }
    }

    let source: InstrumentSearchSource | undefined;
    if (rawArgs.source !== undefined) {
      if (
        typeof rawArgs.source !== "string" ||
        !(INSTRUMENT_SEARCH_SOURCES as readonly string[]).includes(rawArgs.source)
      ) {
        return {
          result: textResult(
            {
              error: `Invalid source "${String(rawArgs.source)}". Expected one of: ${INSTRUMENT_SEARCH_SOURCES.join(", ")}.`,
              code: "INVALID_ARGUMENTS",
            },
            true,
          ),
          failed: true,
          errorMessage: "Invalid source",
        };
      }
      source = rawArgs.source as InstrumentSearchSource;
    }

    try {
      const routed = await searchRoutedInstruments(query.data, {
        ...this.options.yahooProviderOptions,
        includeLocalAliases: false,
        ...(source !== undefined ? { source } : {}),
        ...(this.options.providers?.marketRouter
          ? { providers: this.options.providers.marketRouter }
          : {}),
      });
      return this.recordAndFormatDataTool(
        run,
        toolName,
        routed.source,
        routed.title,
        routed.payload,
      );
    } catch (error) {
      const gapSource =
        source && source !== "auto"
          ? `${source}:find_instrument`
          : error instanceof DataSourceError && CONTROLLED_FIND_INSTRUMENT_SOURCES.has(error.source)
            ? error.source
            : "yahoo:find_instrument";
      return this.recordDataGap(
        run,
        toolName,
        gapSource,
        { query: query.data, ...(source !== undefined ? { source } : {}) },
        error,
      );
    }
  }

  private async handleEastmoneyFundFlow(
    run: RunContext,
    rawArgs: Record<string, unknown>,
  ): Promise<InternalToolExecution> {
    const tool = "eastmoney_fund_flow";
    const source = EASTMONEY_FUND_FLOW_SOURCE;
    const ticker = typeof rawArgs.ticker === "string" ? rawArgs.ticker.trim() : "";
    const period = rawArgs.period;
    const days = rawArgs.days;

    const validTicker = ticker.length > 0 && ticker.length <= 32;
    const validPeriod = period === undefined || period === "daily" || period === "min";
    const validDays =
      days === undefined ||
      (typeof days === "number" &&
        Number.isInteger(days) &&
        days >= MIN_FUND_FLOW_DAYS &&
        days <= MAX_FUND_FLOW_DAYS);

    if (!validTicker || !validPeriod || !validDays) {
      return {
        result: textResult(
          {
            error: `Invalid eastmoney_fund_flow arguments: expected ticker (1–32 chars), optional period ("daily"|"min"), and optional days (${MIN_FUND_FLOW_DAYS}–${MAX_FUND_FLOW_DAYS}).`,
            code: "INVALID_ARGUMENTS",
          },
          true,
        ),
        failed: true,
        errorMessage: "Invalid eastmoney_fund_flow arguments",
      };
    }

    try {
      const provider =
        this.options.providers?.eastmoneyFundFlow ??
        ((opts: EastmoneyFundFlowOptions): Promise<EastmoneyFundFlowResult> =>
          fetchEastmoneyFundFlow(opts));
      const result = await provider({
        ticker,
        ...(period !== undefined ? { period: period as FundFlowPeriod } : {}),
        ...(days !== undefined ? { days } : {}),
        now: this.now,
      });

      if (result.coverage.empty || result.rows.length === 0) {
        return this.recordDataGap(
          run,
          tool,
          source,
          rawArgs,
          new DataSourceError({
            source,
            message: `Eastmoney fund flow returned no readable data points for "${result.ticker}" (${result.coverage.gapReason ?? "empty_klines"}).`,
            guidance:
              "东方财富未返回该标的的有效主力资金流记录（可能停牌、新上市或暂无资金流覆盖）。",
          }),
        );
      }

      return this.recordAndFormatDataTool(
        run,
        tool,
        source,
        expectedMarketTitle("eastmoney", "fund_flow", result.ticker),
        result,
      );
    } catch (error) {
      return this.recordDataGap(run, tool, source, rawArgs, error);
    }
  }

  private async handleCnHkFundamentals(
    run: RunContext,
    rawArgs: Record<string, unknown>,
  ): Promise<InternalToolExecution> {
    const tool = "cn_hk_fundamentals";
    const source = EASTMONEY_FUNDAMENTALS_SOURCE;
    const ticker = typeof rawArgs.ticker === "string" ? rawArgs.ticker.trim() : "";
    const periods = rawArgs.periods;
    const includeForecast = rawArgs.includeForecast;

    const validTicker = ticker.length > 0 && ticker.length <= 32;
    const validPeriods =
      periods === undefined ||
      (typeof periods === "number" &&
        Number.isInteger(periods) &&
        periods >= MIN_FUNDAMENTALS_PERIODS &&
        periods <= MAX_FUNDAMENTALS_PERIODS);
    const validIncludeForecast =
      includeForecast === undefined || typeof includeForecast === "boolean";

    if (!validTicker || !validPeriods || !validIncludeForecast) {
      return {
        result: textResult(
          {
            error: `Invalid cn_hk_fundamentals arguments: expected ticker (1–32 chars), optional periods (${MIN_FUNDAMENTALS_PERIODS}–${MAX_FUNDAMENTALS_PERIODS}), and optional boolean includeForecast.`,
            code: "INVALID_ARGUMENTS",
          },
          true,
        ),
        failed: true,
        errorMessage: "Invalid cn_hk_fundamentals arguments",
      };
    }

    try {
      const provider =
        this.options.providers?.eastmoneyFundamentals ??
        ((opts: EastmoneyFundamentalsOptions): Promise<EastmoneyFundamentalsResult> =>
          fetchEastmoneyFundamentals(opts));
      const result = await provider({
        ticker,
        ...(periods !== undefined ? { periods } : {}),
        ...(includeForecast !== undefined ? { includeForecast } : {}),
        now: this.now,
      });

      if (result.coverage.empty || result.periods.length === 0) {
        return this.recordDataGap(
          run,
          tool,
          source,
          rawArgs,
          new DataSourceError({
            source,
            message: `Eastmoney fundamentals returned no readable periods for "${result.ticker}" (${result.coverage.gaps.join(", ") || "empty_result"}).`,
            guidance:
              "东方财富未返回该标的的有效财务指标记录（可能为新上市、退市或暂无财务覆盖）。",
          }),
        );
      }

      return this.recordAndFormatDataTool(
        run,
        tool,
        source,
        expectedMarketTitle("eastmoney", "fundamentals", result.ticker),
        result,
      );
    } catch (error) {
      return this.recordDataGap(run, tool, source, rawArgs, error);
    }
  }

  private async handleCnHkAnnouncements(
    run: RunContext,
    rawArgs: Record<string, unknown>,
  ): Promise<InternalToolExecution> {
    const tool = "cn_hk_announcements";
    const source = EASTMONEY_ANNOUNCEMENTS_SOURCE;
    const ticker = typeof rawArgs.ticker === "string" ? rawArgs.ticker.trim() : "";
    const limit = rawArgs.limit;
    const page = rawArgs.page;
    const category = rawArgs.category;

    const validTicker = ticker.length > 0 && ticker.length <= 32;
    const validLimit =
      limit === undefined ||
      (typeof limit === "number" &&
        Number.isInteger(limit) &&
        limit >= MIN_ANNOUNCEMENTS_LIMIT &&
        limit <= MAX_ANNOUNCEMENTS_LIMIT);
    const validPage =
      page === undefined ||
      (typeof page === "number" &&
        Number.isInteger(page) &&
        page >= MIN_ANNOUNCEMENTS_PAGE &&
        page <= MAX_ANNOUNCEMENTS_PAGE);
    const validCategory =
      category === undefined ||
      (typeof category === "string" &&
        (ANNOUNCEMENT_CATEGORIES as readonly string[]).includes(category));

    if (!validTicker || !validLimit || !validPage || !validCategory) {
      return {
        result: textResult(
          {
            error: `Invalid cn_hk_announcements arguments: expected ticker (1–32 chars), optional limit (${MIN_ANNOUNCEMENTS_LIMIT}–${MAX_ANNOUNCEMENTS_LIMIT}), optional page (${MIN_ANNOUNCEMENTS_PAGE}–${MAX_ANNOUNCEMENTS_PAGE}), and optional category (${ANNOUNCEMENT_CATEGORIES.join("|")}).`,
            code: "INVALID_ARGUMENTS",
          },
          true,
        ),
        failed: true,
        errorMessage: "Invalid cn_hk_announcements arguments",
      };
    }

    try {
      const provider =
        this.options.providers?.eastmoneyAnnouncements ??
        ((opts: EastmoneyAnnouncementsOptions): Promise<EastmoneyAnnouncementsResult> =>
          fetchEastmoneyAnnouncements(opts));
      const result = await provider({
        ticker,
        ...(limit !== undefined ? { limit } : {}),
        ...(page !== undefined ? { page } : {}),
        ...(category !== undefined ? { category: category as AnnouncementCategory } : {}),
        now: this.now,
      });

      if (result.coverage.empty || result.items.length === 0) {
        return this.recordDataGap(
          run,
          tool,
          source,
          rawArgs,
          new DataSourceError({
            source,
            message: `Eastmoney announcements returned no readable items for "${result.ticker}" (${result.coverage.gaps.join(", ") || "empty_result"}).`,
            guidance: "东方财富未返回该标的的有效官方公告记录（可能该分类或页码下暂无公告）。",
          }),
        );
      }

      return this.recordAndFormatDataTool(
        run,
        tool,
        source,
        expectedMarketTitle("eastmoney", "announcements", result.ticker),
        result,
      );
    } catch (error) {
      return this.recordDataGap(run, tool, source, rawArgs, error);
    }
  }

  private async handleYahooCorporateActions(
    run: RunContext,
    rawArgs: Record<string, unknown>,
  ): Promise<InternalToolExecution> {
    const ticker = marketSymbolSchema.safeParse(
      typeof rawArgs.ticker === "string" ? rawArgs.ticker.trim().toUpperCase() : rawArgs.ticker,
    );
    const { startDate, endDate } = rawArgs;
    if (
      !ticker.success ||
      typeof startDate !== "string" ||
      typeof endDate !== "string" ||
      !validActionWindow(startDate, endDate)
    ) {
      return {
        result: textResult(
          {
            error:
              "Expected ticker and valid YYYY-MM-DD startDate/endDate (start inclusive, end exclusive, at most 3660 days).",
          },
          true,
        ),
        failed: true,
        errorMessage: "Invalid corporate action query",
      };
    }
    const toolName = "yahoo_corporate_actions";
    const source = "yahoo:corporate_actions";
    try {
      const payload = await fetchYahooCorporateActions(
        ticker.data,
        startDate,
        endDate,
        this.options.yahooProviderOptions,
      );
      return this.recordAndFormatDataTool(
        run,
        toolName,
        source,
        `Yahoo Finance Corporate Actions: ${ticker.data}`,
        payload,
      );
    } catch (error) {
      return this.recordDataGap(
        run,
        toolName,
        source,
        { ticker: ticker.data, startDate, endDate },
        error,
      );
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
    const lifecycle = this.getRunLifecycleError(run);
    if (lifecycle !== undefined) throw lifecycle;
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
    const priorFailures = run.consecutiveQuantFailures.get(toolName) ?? 0;
    if (priorFailures >= QUANT_CIRCUIT_BREAKER_THRESHOLD) {
      const errorMessage = `Tool "${toolName}" circuit breaker is open after ${priorFailures} consecutive failures in this run.`;
      return {
        result: textResult(
          {
            error: errorMessage,
            code: "CIRCUIT_OPEN",
            toolName,
            consecutiveFailures: priorFailures,
            guidance: QUANT_CIRCUIT_BREAKER_GUIDANCE,
          },
          true,
        ),
        failed: true,
        errorMessage,
      };
    }

    const source = createRepositoryReferenceSource(this.options.repository, run.sessionId);
    let execution: QuantToolExecutionResult;
    try {
      execution = await executeQuantTool(toolName, rawArgs, source);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const nextFailures = priorFailures + 1;
      run.consecutiveQuantFailures.set(toolName, nextFailures);
      if (nextFailures >= QUANT_CIRCUIT_BREAKER_THRESHOLD) {
        const circuitError = `Tool "${toolName}" circuit breaker is open after ${nextFailures} consecutive failures in this run.`;
        return {
          result: textResult(
            {
              error: circuitError,
              code: "CIRCUIT_OPEN",
              toolName,
              consecutiveFailures: nextFailures,
              lastError: message,
              guidance: QUANT_CIRCUIT_BREAKER_GUIDANCE,
            },
            true,
          ),
          failed: true,
          errorMessage: circuitError,
        };
      }
      return {
        result: textResult(
          {
            error: message,
            code: "COMPUTE_ERROR",
            example: QUANT_TOOL_EXAMPLES[toolName],
          },
          true,
        ),
        failed: true,
        errorMessage: message,
      };
    }

    if (!execution.ok) {
      const nextFailures = priorFailures + 1;
      run.consecutiveQuantFailures.set(toolName, nextFailures);
      if (nextFailures >= QUANT_CIRCUIT_BREAKER_THRESHOLD) {
        const circuitError = `Tool "${toolName}" circuit breaker is open after ${nextFailures} consecutive failures in this run.`;
        return {
          result: textResult(
            {
              error: circuitError,
              code: "CIRCUIT_OPEN",
              toolName,
              consecutiveFailures: nextFailures,
              lastError: execution.error,
              guidance: QUANT_CIRCUIT_BREAKER_GUIDANCE,
            },
            true,
          ),
          failed: true,
          errorMessage: circuitError,
        };
      }
      return {
        result: textResult(
          {
            error: execution.error,
            code: execution.code,
            ...(execution.evidenceId !== undefined ? { evidenceId: execution.evidenceId } : {}),
            ...(execution.path !== undefined ? { path: execution.path } : {}),
            ...(execution.example !== undefined ? { example: execution.example } : {}),
          },
          true,
        ),
        failed: true,
        errorMessage: execution.error,
      };
    }

    run.consecutiveQuantFailures.set(toolName, 0);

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
      if (error instanceof RunAgentLifecycleError) {
        return {
          result: textResult(
            { error: error.message, code: error.errorCode, errorCode: error.errorCode },
            true,
          ),
          failed: true,
          errorMessage: error.message,
          errorCode: error.errorCode,
        };
      }
      const message = error instanceof Error ? error.message : String(error);
      const lifecycleCode = /^(RUN_CANCELLED|RUN_EXPIRED):/.exec(message)?.[1] as
        | "RUN_CANCELLED"
        | "RUN_EXPIRED"
        | undefined;
      return {
        result: textResult(
          {
            error: message,
            code: lifecycleCode ?? "AGENT_EXECUTION_ERROR",
            ...(lifecycleCode ? { errorCode: lifecycleCode } : {}),
          },
          true,
        ),
        failed: true,
        errorMessage: message,
        ...(lifecycleCode ? { errorCode: lifecycleCode } : {}),
      };
    }
  }

  private async handleRunAgents(
    run: RunContext,
    rawArgs: Record<string, unknown>,
  ): Promise<InternalToolExecution> {
    if (!run.allowDelegation) {
      const message =
        "Specialist delegation (run_agents) is disabled for this run (Plan mode or specialist sub-session).";
      return {
        result: textResult({ error: message, code: "DELEGATION_DISABLED" }, true),
        failed: true,
        errorMessage: message,
      };
    }

    const rawTasks = rawArgs.tasks;
    if (!Array.isArray(rawTasks) || rawTasks.length < 1 || rawTasks.length > MAX_RUN_AGENTS_TASKS) {
      const message = `run_agents requires a "tasks" array with 1 to ${MAX_RUN_AGENTS_TASKS} items.`;
      return {
        result: textResult({ error: message, code: "INVALID_ARGUMENTS" }, true),
        failed: true,
        errorMessage: message,
      };
    }

    const validatedTasks: Array<{
      agent: SpecialistRole;
      brief: string;
      evidenceIds: string[];
    }> = [];

    for (let taskIdx = 0; taskIdx < rawTasks.length; taskIdx++) {
      const item = rawTasks[taskIdx];
      if (!isPlainRecord(item)) {
        const message = `run_agents "tasks[${taskIdx}]" must be an object.`;
        return {
          result: textResult({ error: message, code: "INVALID_ARGUMENTS" }, true),
          failed: true,
          errorMessage: message,
        };
      }

      const rawAgent = typeof item.agent === "string" ? item.agent.trim() : "";
      if (!isSpecialistRole(rawAgent)) {
        const message = `Invalid specialist agent "${rawAgent}" at tasks[${taskIdx}]. Expected one of: ${SPECIALIST_ROLES.join(", ")}.`;
        return {
          result: textResult(
            { error: message, code: "INVALID_ARGUMENTS", allowedAgents: SPECIALIST_ROLES },
            true,
          ),
          failed: true,
          errorMessage: message,
        };
      }

      const rawBrief = item.brief ?? item.task;
      const brief = typeof rawBrief === "string" ? rawBrief.trim() : "";
      if (brief.length === 0) {
        const message = `run_agents "tasks[${taskIdx}]" requires a non-empty "brief" (or "task") string.`;
        return {
          result: textResult({ error: message, code: "INVALID_ARGUMENTS" }, true),
          failed: true,
          errorMessage: message,
        };
      }
      if (brief.length > MAX_RUN_AGENT_BRIEF_CHARS) {
        const message = `run_agents "tasks[${taskIdx}].brief" exceeds maximum length of ${MAX_RUN_AGENT_BRIEF_CHARS} characters.`;
        return {
          result: textResult({ error: message, code: "INVALID_ARGUMENTS" }, true),
          failed: true,
          errorMessage: message,
        };
      }

      const rawEvidence = item.evidence ?? item.evidenceIds;
      const evidenceIds: string[] = [];
      if (rawEvidence !== undefined) {
        if (!Array.isArray(rawEvidence)) {
          const message = `run_agents "tasks[${taskIdx}].evidence" (or "evidenceIds") must be an array of ev_<8hex> IDs.`;
          return {
            result: textResult({ error: message, code: "INVALID_ARGUMENTS" }, true),
            failed: true,
            errorMessage: message,
          };
        }
        if (rawEvidence.length > MAX_RUN_AGENT_EVIDENCE_IDS) {
          const message = `run_agents "tasks[${taskIdx}]" accepts at most ${MAX_RUN_AGENT_EVIDENCE_IDS} evidence IDs.`;
          return {
            result: textResult({ error: message, code: "INVALID_ARGUMENTS" }, true),
            failed: true,
            errorMessage: message,
          };
        }
        const seen = new Set<string>();
        for (let i = 0; i < rawEvidence.length; i++) {
          const ev = rawEvidence[i];
          const trimmed = typeof ev === "string" ? ev.trim() : "";
          if (!EVIDENCE_ID_RE.test(trimmed)) {
            const message = `Invalid evidenceId at tasks[${taskIdx}].evidence[${i}] ("${String(ev)}"); expected ev_<8hex>.`;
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

      validatedTasks.push({ agent: rawAgent, brief, evidenceIds });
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

    const settled = await Promise.allSettled(
      validatedTasks.map((task) =>
        handler({
          runId: run.runId,
          sessionId: run.sessionId,
          ...(run.turnId !== undefined ? { turnId: run.turnId } : {}),
          agent: task.agent,
          brief: task.brief,
          task: task.brief,
          evidenceIds: task.evidenceIds,
        }),
      ),
    );

    const results: RunAgentsPreviewItem[] = [];
    let succeededCount = 0;
    let firstEvidenceId: string | undefined;
    let lifecycleErrorCode: "RUN_CANCELLED" | "RUN_EXPIRED" | undefined;

    for (let i = 0; i < settled.length; i++) {
      const outcome = settled[i];
      const task = validatedTasks[i];
      if (!outcome || !task) continue;
      if (outcome.status === "fulfilled") {
        succeededCount += 1;
        if (firstEvidenceId === undefined) {
          firstEvidenceId = outcome.value.evidenceId;
        }
        results.push({
          agent: outcome.value.agent,
          status: "succeeded",
          evidenceId: outcome.value.evidenceId,
          label: outcome.value.label,
          report: outcome.value.report,
          ...(outcome.value.summary !== undefined ? { summary: outcome.value.summary } : {}),
          ...(outcome.value.durationMs !== undefined
            ? { durationMs: outcome.value.durationMs }
            : {}),
        });
      } else {
        const reason = outcome.reason;
        const message = reason instanceof Error ? reason.message : String(reason);
        if (reason instanceof RunAgentLifecycleError) {
          lifecycleErrorCode = reason.errorCode;
        } else {
          const match = /^(RUN_CANCELLED|RUN_EXPIRED):/.exec(message)?.[1] as
            | "RUN_CANCELLED"
            | "RUN_EXPIRED"
            | undefined;
          if (match !== undefined) {
            lifecycleErrorCode = match;
          }
        }
        results.push({
          agent: task.agent,
          status: "failed",
          error: message,
        });
      }
    }

    const failedCount = results.length - succeededCount;
    const allFailed = succeededCount === 0;
    const text = formatBoundedRunAgentsPayload(
      results,
      succeededCount,
      failedCount,
      this.maxPreviewBytes,
    );

    return {
      result: textResult(text, allFailed),
      ...(firstEvidenceId !== undefined ? { evidenceId: firstEvidenceId } : {}),
      failed: allFailed,
      ...(allFailed
        ? {
            errorMessage:
              results.find((item) => item.error !== undefined)?.error ??
              "All specialist tasks failed.",
          }
        : {}),
      ...(allFailed && lifecycleErrorCode !== undefined ? { errorCode: lifecycleErrorCode } : {}),
    };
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
    const longportProxy = this.options.longport?.activeProxy;
    const fuyaoProxy = this.options.fuyao?.activeProxy;
    const proxies = [
      ...this.proxies,
      ...(longportProxy ? [longportProxy] : []),
      ...(fuyaoProxy ? [fuyaoProxy] : []),
    ];
    if (BUILTIN_TOOL_NAMES.has(toolName) || proxies.length === 0) {
      return {
        result: textResult({ error: `Unknown tool "${toolName}".`, code: "UNKNOWN_TOOL" }, true),
        failed: true,
        errorMessage: `Unknown tool ${toolName}`,
      };
    }

    let lastNotAllowed: ToolNotAllowedError | undefined;
    for (const proxy of proxies) {
      try {
        const proxyResult = await proxy.callTool(
          run.sessionId,
          toolName,
          rawArgs,
          this.options.onEvidenceRecorded,
          Object.freeze({
            sessionId: run.sessionId,
            runId: run.runId,
            ...(run.turnId !== undefined ? { turnId: run.turnId } : {}),
            generation: run.generation,
          }) satisfies PassthroughRunContext,
          (requestContext) => {
            const lifecycle = this.getRunContextError(run);
            if (
              requestContext.sessionId !== run.sessionId ||
              requestContext.runId !== run.runId ||
              requestContext.turnId !== run.turnId ||
              requestContext.generation !== run.generation
            ) {
              throw new ProxyRunInactiveError("RUN_EXPIRED");
            }
            if (lifecycle !== undefined) throw new ProxyRunInactiveError(lifecycle.errorCode);
          },
        );
        return {
          result: textResult(proxyResult.previewText, proxyResult.isError),
          evidenceId: proxyResult.evidenceId,
          failed: proxyResult.isError,
          ...(proxyResult.isError ? { errorMessage: proxyResult.record.summary } : {}),
        };
      } catch (error) {
        if (error instanceof ProxyRunInactiveError) {
          return {
            result: textResult({ error: error.message, errorCode: error.errorCode }, true),
            failed: true,
            errorMessage: error.message,
            errorCode: error.errorCode,
          };
        }
        if (error instanceof ToolNotAllowedError) {
          lastNotAllowed = error;
          continue;
        }
        const message = "外部数据源不可用，请检查数据源配置。";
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
        errorCode: "TOOL_NOT_ALLOWED",
      };
    }

    return {
      result: textResult({ error: `Unknown tool "${toolName}".`, code: "UNKNOWN_TOOL" }, true),
      failed: true,
      errorMessage: `Unknown tool ${toolName}`,
    };
  }

  private getRunContextError(run: RunContext): RunLifecycleError | undefined {
    const lifecycle = this.getRunLifecycleError(run);
    if (lifecycle !== undefined) return lifecycle;
    const current = this.runs.get(run.runId);
    if (current !== run || current.turnId !== run.turnId || current.generation !== run.generation) {
      return new RunLifecycleError(
        "RUN_EXPIRED",
        "MCP run no longer belongs to the active turn generation.",
      );
    }
    return undefined;
  }
}

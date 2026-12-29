import { DataSourceError } from "./data-source-error.js";
import type { PerHostRateLimiter } from "./rate-limiter.js";
import { safeFetchText } from "./safe-fetch.js";
import { type NormalizedSymbol, expectedMarketUrl, normalizeSymbol } from "./symbol-normalizer.js";

export const EASTMONEY_FUND_FLOW_SOURCE = "eastmoney:fund_flow";
export const EASTMONEY_FUND_FLOW_DAILY_URL =
  "https://push2his.eastmoney.com/api/qt/stock/fflow/daykline/get";
export const EASTMONEY_FUND_FLOW_MIN_URL =
  "https://push2.eastmoney.com/api/qt/stock/fflow/kline/get";

export const DEFAULT_FUND_FLOW_DAYS = 30;
export const MIN_FUND_FLOW_DAYS = 1;
export const MAX_FUND_FLOW_DAYS = 120;

const FUND_FLOW_FIELDS1 = "f1,f2,f3,f7";
const FUND_FLOW_FIELDS2 = "f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61,f62,f63,f64,f65";
const DAILY_TIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MIN_TIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2})(?::(\d{2}))?)?$/;
const HTML_RESPONSE_PATTERN = /^(?:<!doctype\s+html\b|<html\b|<head\b|<body\b|<script\b)/i;
const MAX_NAME_LENGTH = 64;

export type FundFlowPeriod = "daily" | "min";

export type FundFlowGapReason = "empty_klines" | "all_rows_malformed" | null;

export interface EastmoneyFundFlowOptions {
  ticker: string;
  period?: FundFlowPeriod | undefined;
  days?: number | undefined;
  fetchImpl?: typeof fetch | undefined;
  rateLimiter?: PerHostRateLimiter | undefined;
  minIntervalMs?: number | undefined;
  timeoutMs?: number | undefined;
  signal?: AbortSignal | undefined;
  now?: (() => string) | undefined;
}

export interface EastmoneyFundFlowPoint {
  time: string;
  mainNetInflow: number;
  smallNetInflow: number;
  mediumNetInflow: number;
  largeNetInflow: number;
  superLargeNetInflow: number;
  mainNetInflowPct: number | null;
  smallNetInflowPct: number | null;
  mediumNetInflowPct: number | null;
  largeNetInflowPct: number | null;
  superLargeNetInflowPct: number | null;
  close: number | null;
  changePct: number | null;
}

export interface EastmoneyFundFlowSummary {
  pointCount: number;
  totalMainNetInflow: number;
  totalSmallNetInflow: number;
  totalMediumNetInflow: number;
  totalLargeNetInflow: number;
  totalSuperLargeNetInflow: number;
  latestMainNetInflow: number | null;
  latestTime: string | null;
  averageMainNetInflow: number | null;
  positiveMainDays: number;
  negativeMainDays: number;
}

export interface EastmoneyFundFlowCoverage {
  source: typeof EASTMONEY_FUND_FLOW_SOURCE;
  requestedDays: number;
  returnedPoints: number;
  droppedMalformedRows: number;
  empty: boolean;
  gapReason: FundFlowGapReason;
}

export interface EastmoneyFundFlowResult {
  provider: "eastmoney";
  ticker: string;
  secid: string;
  name: string | null;
  currency: "CNY" | "HKD";
  period: FundFlowPeriod;
  days: number;
  rows: EastmoneyFundFlowPoint[];
  summary: EastmoneyFundFlowSummary;
  asOf: string;
  sourceUrl: string;
  coverage: EastmoneyFundFlowCoverage;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isValidCalendarDate(yearStr: string, monthStr: string, dayStr: string): boolean {
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

function isValidPointTime(rawTime: string, period: FundFlowPeriod): boolean {
  if (period === "daily") {
    const match = DAILY_TIME_PATTERN.exec(rawTime);
    if (!match?.[1] || !match[2] || !match[3]) {
      return false;
    }
    return isValidCalendarDate(match[1], match[2], match[3]);
  }
  const match = MIN_TIME_PATTERN.exec(rawTime);
  if (!match?.[1] || !match[2] || !match[3]) {
    return false;
  }
  if (!isValidCalendarDate(match[1], match[2], match[3])) {
    return false;
  }
  if (match[4] !== undefined && match[5] !== undefined) {
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = match[6] !== undefined ? Number(match[6]) : 0;
    if (hour > 23 || minute > 59 || second > 59) {
      return false;
    }
  }
  return true;
}

function parseFiniteNumber(raw: string | undefined): number | null {
  if (raw === undefined) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed === "-" || trimmed === "--") {
    return null;
  }
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

function resolveSupportedSymbol(ticker: string): {
  normalized: NormalizedSymbol;
  secid: string;
  currency: "CNY" | "HKD";
} {
  const normalized = normalizeSymbol(ticker);
  if (
    (normalized.market !== "a_share" && normalized.market !== "hk_equity") ||
    normalized.providers.eastmoneySecid === null
  ) {
    throw new DataSourceError({
      source: EASTMONEY_FUND_FLOW_SOURCE,
      message: `Eastmoney fund flow only supports A-share and HK equity symbols, got "${normalized.canonical}" (${normalized.market}).`,
      guidance:
        "东方财富主力资金流仅支持 A 股（沪深京）与港股标的（如 600519.SH、000001.SZ、830799.BJ、0700.HK）；美股、加密货币与指数不支持此工具。",
    });
  }

  return {
    normalized,
    secid: normalized.providers.eastmoneySecid,
    currency: normalized.market === "hk_equity" ? "HKD" : "CNY",
  };
}

function validatePeriod(period: FundFlowPeriod | undefined): FundFlowPeriod {
  const resolved = period ?? "daily";
  if (resolved !== "daily" && resolved !== "min") {
    throw new DataSourceError({
      source: EASTMONEY_FUND_FLOW_SOURCE,
      message: `Invalid fund flow period "${String(period)}". Expected "daily" or "min".`,
      guidance: 'period 参数仅支持 "daily"（日线）或 "min"（分钟线）。',
    });
  }
  return resolved;
}

function validateDays(days: number | undefined): number {
  const resolved = days ?? DEFAULT_FUND_FLOW_DAYS;
  if (
    typeof resolved !== "number" ||
    !Number.isInteger(resolved) ||
    resolved < MIN_FUND_FLOW_DAYS ||
    resolved > MAX_FUND_FLOW_DAYS
  ) {
    throw new DataSourceError({
      source: EASTMONEY_FUND_FLOW_SOURCE,
      message: `Invalid fund flow days "${String(days)}". Expected an integer between ${MIN_FUND_FLOW_DAYS} and ${MAX_FUND_FLOW_DAYS}.`,
      guidance: `days 参数必须为 ${MIN_FUND_FLOW_DAYS} 至 ${MAX_FUND_FLOW_DAYS} 之间的整数。`,
    });
  }
  return resolved;
}

export function buildEastmoneyFundFlowUrl(
  secid: string,
  period: FundFlowPeriod,
  days: number,
): string {
  const baseUrl = period === "daily" ? EASTMONEY_FUND_FLOW_DAILY_URL : EASTMONEY_FUND_FLOW_MIN_URL;
  const params = new URLSearchParams({
    lmt: String(days),
    klt: period === "daily" ? "101" : "1",
    secid,
    fields1: FUND_FLOW_FIELDS1,
    fields2: FUND_FLOW_FIELDS2,
  });
  return `${baseUrl}?${params.toString()}`;
}

function parseFundFlowJson(rawText: string): Record<string, unknown> {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    throw new DataSourceError({
      source: EASTMONEY_FUND_FLOW_SOURCE,
      message: "Eastmoney fund flow returned an empty response body.",
      guidance: "东方财富资金流接口返回空响应（可能触发风控或网络中断），请稍后重试。",
    });
  }

  if (trimmed.startsWith("<") || HTML_RESPONSE_PATTERN.test(trimmed)) {
    throw new DataSourceError({
      source: EASTMONEY_FUND_FLOW_SOURCE,
      message: "Eastmoney fund flow returned an HTML/anti-bot response instead of JSON.",
      guidance: "东方财富资金流接口返回 HTML 页面（疑似触发风控/反爬拦截），请降低请求频率后重试。",
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (cause) {
    throw new DataSourceError({
      source: EASTMONEY_FUND_FLOW_SOURCE,
      message: `Eastmoney fund flow returned invalid JSON: ${cause instanceof Error ? cause.message : String(cause)}`,
      guidance: "东方财富资金流接口返回非 JSON 内容（可能触发风控/反爬），请稍后重试。",
      cause,
    });
  }

  if (!isRecord(parsed)) {
    throw new DataSourceError({
      source: EASTMONEY_FUND_FLOW_SOURCE,
      message: "Eastmoney fund flow returned a non-object JSON payload.",
      guidance: "东方财富资金流接口返回结构异常，请稍后重试。",
    });
  }

  if (typeof parsed.rc !== "number" || !Number.isFinite(parsed.rc)) {
    throw new DataSourceError({
      source: EASTMONEY_FUND_FLOW_SOURCE,
      message: "Eastmoney fund flow response is missing a valid numeric status code (rc).",
      guidance: "东方财富资金流接口响应缺少有效状态码（可能触发风控或协议变更），请稍后重试。",
    });
  }

  if (parsed.rc !== 0) {
    throw new DataSourceError({
      source: EASTMONEY_FUND_FLOW_SOURCE,
      message: `Eastmoney fund flow rejected request with rc=${parsed.rc}.`,
      guidance: `东方财富资金流接口返回错误码 rc=${parsed.rc}（疑似触发风控、限流或标的不可用），请稍后重试。`,
    });
  }

  return parsed;
}

function parseKlineRow(rawRow: unknown, period: FundFlowPeriod): EastmoneyFundFlowPoint | null {
  if (typeof rawRow !== "string") {
    return null;
  }
  const parts = rawRow.split(",");
  if (parts.length < 6) {
    return null;
  }

  const time = parts[0]?.trim() ?? "";
  if (!isValidPointTime(time, period)) {
    return null;
  }

  const mainNetInflow = parseFiniteNumber(parts[1]);
  const smallNetInflow = parseFiniteNumber(parts[2]);
  const mediumNetInflow = parseFiniteNumber(parts[3]);
  const largeNetInflow = parseFiniteNumber(parts[4]);
  const superLargeNetInflow = parseFiniteNumber(parts[5]);

  if (
    mainNetInflow === null ||
    smallNetInflow === null ||
    mediumNetInflow === null ||
    largeNetInflow === null ||
    superLargeNetInflow === null
  ) {
    return null;
  }

  return {
    time,
    mainNetInflow,
    smallNetInflow,
    mediumNetInflow,
    largeNetInflow,
    superLargeNetInflow,
    mainNetInflowPct: parseFiniteNumber(parts[6]),
    smallNetInflowPct: parseFiniteNumber(parts[7]),
    mediumNetInflowPct: parseFiniteNumber(parts[8]),
    largeNetInflowPct: parseFiniteNumber(parts[9]),
    superLargeNetInflowPct: parseFiniteNumber(parts[10]),
    close: parseFiniteNumber(parts[11]),
    changePct: parseFiniteNumber(parts[12]),
  };
}

function summarizePoints(points: readonly EastmoneyFundFlowPoint[]): EastmoneyFundFlowSummary {
  let totalMainNetInflow = 0;
  let totalSmallNetInflow = 0;
  let totalMediumNetInflow = 0;
  let totalLargeNetInflow = 0;
  let totalSuperLargeNetInflow = 0;
  let positiveMainDays = 0;
  let negativeMainDays = 0;

  for (const point of points) {
    totalMainNetInflow += point.mainNetInflow;
    totalSmallNetInflow += point.smallNetInflow;
    totalMediumNetInflow += point.mediumNetInflow;
    totalLargeNetInflow += point.largeNetInflow;
    totalSuperLargeNetInflow += point.superLargeNetInflow;
    if (point.mainNetInflow > 0) {
      positiveMainDays += 1;
    } else if (point.mainNetInflow < 0) {
      negativeMainDays += 1;
    }
  }

  const latest = points.length > 0 ? points[points.length - 1] : undefined;

  return {
    pointCount: points.length,
    totalMainNetInflow,
    totalSmallNetInflow,
    totalMediumNetInflow,
    totalLargeNetInflow,
    totalSuperLargeNetInflow,
    latestMainNetInflow: latest?.mainNetInflow ?? null,
    latestTime: latest?.time ?? null,
    averageMainNetInflow: points.length > 0 ? totalMainNetInflow / points.length : null,
    positiveMainDays,
    negativeMainDays,
  };
}

function sanitizeSecurityName(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  return trimmed.slice(0, MAX_NAME_LENGTH);
}

export async function fetchEastmoneyFundFlow(
  options: EastmoneyFundFlowOptions,
): Promise<EastmoneyFundFlowResult> {
  const { normalized, secid, currency } = resolveSupportedSymbol(options.ticker);
  const period = validatePeriod(options.period);
  const days = validateDays(options.days);
  const sourceUrl = expectedMarketUrl("eastmoney", normalized, "fund_flow");
  const requestUrl = buildEastmoneyFundFlowUrl(secid, period, days);

  const rawText = await safeFetchText(requestUrl, {
    source: EASTMONEY_FUND_FLOW_SOURCE,
    headers: {
      Accept: "application/json, text/plain, */*",
      Referer: "https://data.eastmoney.com/",
    },
    fetchImpl: options.fetchImpl,
    rateLimiter: options.rateLimiter,
    minIntervalMs: options.minIntervalMs,
    timeoutMs: options.timeoutMs,
    signal: options.signal,
  });

  const payload = parseFundFlowJson(rawText);
  const asOf = options.now?.() ?? new Date().toISOString();

  if (payload.data === null || payload.data === undefined) {
    return {
      provider: "eastmoney",
      ticker: normalized.canonical,
      secid,
      name: null,
      currency,
      period,
      days,
      rows: [],
      summary: summarizePoints([]),
      asOf,
      sourceUrl,
      coverage: {
        source: EASTMONEY_FUND_FLOW_SOURCE,
        requestedDays: days,
        returnedPoints: 0,
        droppedMalformedRows: 0,
        empty: true,
        gapReason: "empty_klines",
      },
    };
  }

  if (!isRecord(payload.data)) {
    throw new DataSourceError({
      source: EASTMONEY_FUND_FLOW_SOURCE,
      message: "Eastmoney fund flow response data field is not an object.",
      guidance: "东方财富资金流接口返回数据结构异常，请稍后重试。",
    });
  }

  const name = sanitizeSecurityName(payload.data.name);
  const rawKlines = payload.data.klines;

  if (rawKlines === null || rawKlines === undefined) {
    return {
      provider: "eastmoney",
      ticker: normalized.canonical,
      secid,
      name,
      currency,
      period,
      days,
      rows: [],
      summary: summarizePoints([]),
      asOf,
      sourceUrl,
      coverage: {
        source: EASTMONEY_FUND_FLOW_SOURCE,
        requestedDays: days,
        returnedPoints: 0,
        droppedMalformedRows: 0,
        empty: true,
        gapReason: "empty_klines",
      },
    };
  }

  if (!Array.isArray(rawKlines)) {
    throw new DataSourceError({
      source: EASTMONEY_FUND_FLOW_SOURCE,
      message: "Eastmoney fund flow response klines field is not an array.",
      guidance: "东方财富资金流接口返回 klines 字段异常，请稍后重试。",
    });
  }

  if (rawKlines.length === 0) {
    return {
      provider: "eastmoney",
      ticker: normalized.canonical,
      secid,
      name,
      currency,
      period,
      days,
      rows: [],
      summary: summarizePoints([]),
      asOf,
      sourceUrl,
      coverage: {
        source: EASTMONEY_FUND_FLOW_SOURCE,
        requestedDays: days,
        returnedPoints: 0,
        droppedMalformedRows: 0,
        empty: true,
        gapReason: "empty_klines",
      },
    };
  }

  const byTime = new Map<string, EastmoneyFundFlowPoint>();
  let droppedMalformedRows = 0;

  for (const rawRow of rawKlines) {
    const parsed = parseKlineRow(rawRow, period);
    if (parsed === null) {
      droppedMalformedRows += 1;
      continue;
    }
    byTime.set(parsed.time, parsed);
  }

  let rows = Array.from(byTime.values()).sort((a, b) => a.time.localeCompare(b.time));
  const maxRows = period === "daily" ? days : MAX_FUND_FLOW_DAYS;
  if (rows.length > maxRows) {
    rows = rows.slice(-maxRows);
  }

  const empty = rows.length === 0;

  return {
    provider: "eastmoney",
    ticker: normalized.canonical,
    secid,
    name,
    currency,
    period,
    days,
    rows,
    summary: summarizePoints(rows),
    asOf,
    sourceUrl,
    coverage: {
      source: EASTMONEY_FUND_FLOW_SOURCE,
      requestedDays: days,
      returnedPoints: rows.length,
      droppedMalformedRows,
      empty,
      gapReason: empty ? "all_rows_malformed" : null,
    },
  };
}

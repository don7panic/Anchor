import { DataSourceError } from "./data-source-error.js";
import type { PerHostRateLimiter } from "./rate-limiter.js";
import { safeFetchText } from "./safe-fetch.js";
import { type NormalizedSymbol, expectedMarketUrl, normalizeSymbol } from "./symbol-normalizer.js";

export const EASTMONEY_FUNDAMENTALS_SOURCE = "eastmoney:fundamentals";
export const EASTMONEY_ANNOUNCEMENTS_SOURCE = "eastmoney:announcements";

export const EASTMONEY_DATACENTER_URL = "https://datacenter-web.eastmoney.com/api/data/v1/get";
export const EASTMONEY_ANNOUNCEMENTS_URL =
  "https://np-anotice-stock.eastmoney.com/api/security/ann";

export const DEFAULT_FUNDAMENTALS_PERIODS = 6;
export const MIN_FUNDAMENTALS_PERIODS = 1;
export const MAX_FUNDAMENTALS_PERIODS = 12;
export const MAX_FORECAST_ITEMS = 6;

export const DEFAULT_ANNOUNCEMENTS_LIMIT = 10;
export const MIN_ANNOUNCEMENTS_LIMIT = 1;
export const MAX_ANNOUNCEMENTS_LIMIT = 20;
export const DEFAULT_ANNOUNCEMENTS_PAGE = 1;
export const MIN_ANNOUNCEMENTS_PAGE = 1;
export const MAX_ANNOUNCEMENTS_PAGE = 5;

const EASTMONEY_EMPTY_RESULT_CODE = 9201;

const BASE_CODE_PATTERN = /^\d{5,6}$/;
const ART_CODE_PATTERN = /^AN[A-Za-z0-9]{10,32}$/;
const DATE_PREFIX_PATTERN = /^(\d{4})-(\d{2})-(\d{2})(?:[ T]\d{2}:\d{2}:\d{2})?$/;
const DATETIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
const HTML_RESPONSE_PATTERN = /^(?:<!doctype\s+html\b|<html\b|<head\b|<body\b|<script\b)/i;
// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional stripping of ASCII control, BiDi, and HTML angle-bracket characters
const UNSAFE_TEXT_CHARS_PATTERN = /[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069<>]/g;

const MAX_NAME_LENGTH = 64;
const MAX_REPORT_TYPE_LENGTH = 32;
const MAX_METRIC_NAME_LENGTH = 48;
const MAX_FORECAST_TYPE_LENGTH = 24;
const MAX_FORECAST_SUMMARY_LENGTH = 240;
const MAX_ANNOUNCEMENT_TITLE_LENGTH = 200;
const MAX_ANNOUNCEMENT_CATEGORY_LENGTH = 40;
const MAX_ANNOUNCEMENT_CATEGORIES = 5;

export type EastmoneyFundamentalsMarket = "a_share" | "hk_equity";

export type EastmoneyFundamentalsGap =
  | "reporting_currency_unverified"
  | "forecast_not_supported_for_hk"
  | "forecast_unavailable"
  | "forecast_empty"
  | "empty_result"
  | "all_rows_malformed";

export type EastmoneyAnnouncementsGap =
  | "full_text_unavailable"
  | "empty_result"
  | "all_rows_malformed"
  | "category_filter_ignored_for_hk";

export type AnnouncementCategory = "all" | "financial_report" | "major_event" | "financing";

export const ANNOUNCEMENT_CATEGORIES: readonly AnnouncementCategory[] = [
  "all",
  "financial_report",
  "major_event",
  "financing",
];

const CATEGORY_TO_F_NODE: Record<AnnouncementCategory, string> = {
  all: "0",
  financial_report: "1",
  major_event: "5",
  financing: "2",
};

export interface EastmoneyFundamentalsOptions {
  ticker: string;
  periods?: number | undefined;
  includeForecast?: boolean | undefined;
  fetchImpl?: typeof fetch | undefined;
  rateLimiter?: PerHostRateLimiter | undefined;
  minIntervalMs?: number | undefined;
  timeoutMs?: number | undefined;
  signal?: AbortSignal | undefined;
  now?: (() => string) | undefined;
}

export interface EastmoneyFundamentalsPeriod {
  reportDate: string;
  reportType: string | null;
  noticeDate: string | null;
  revenue: number | null;
  revenueYoY: number | null;
  netProfit: number | null;
  netProfitYoY: number | null;
  deductedNetProfit: number | null;
  deductedNetProfitYoY: number | null;
  epsBasic: number | null;
  epsDiluted: number | null;
  epsDeducted: number | null;
  bvps: number | null;
  ocfPerShare: number | null;
  capitalReservePerShare: number | null;
  undistributedProfitPerShare: number | null;
  roeWeighted: number | null;
  roeDiluted: number | null;
  roa: number | null;
  grossMargin: number | null;
  netMargin: number | null;
  debtToAssetRatio: number | null;
  currentRatio: number | null;
  quickRatio: number | null;
  equityMultiplier: number | null;
  operatingCashFlowToRevenue: number | null;
  operatingCashFlowToNetProfit: number | null;
  inventoryTurnoverDays: number | null;
  receivablesTurnoverDays: number | null;
}

export interface EastmoneyForecastItem {
  reportDate: string;
  noticeDate: string | null;
  metricName: string | null;
  forecastType: string | null;
  lowerAmount: number | null;
  upperAmount: number | null;
  lowerChangePct: number | null;
  upperChangePct: number | null;
  summary: string | null;
}

export interface EastmoneyFundamentalsCoverage {
  source: typeof EASTMONEY_FUNDAMENTALS_SOURCE;
  requestedPeriods: number;
  returnedPeriods: number;
  returnedForecasts: number;
  droppedMalformedRows: number;
  empty: boolean;
  gaps: EastmoneyFundamentalsGap[];
}

export interface EastmoneyFundamentalsResult {
  provider: "eastmoney";
  market: EastmoneyFundamentalsMarket;
  ticker: string;
  securityCode: string;
  name: string | null;
  reportingCurrency: "CNY" | null;
  valuationCurrency: "CNY" | "HKD";
  periods: EastmoneyFundamentalsPeriod[];
  forecasts: EastmoneyForecastItem[];
  asOf: string;
  sourceUrl: string;
  coverage: EastmoneyFundamentalsCoverage;
}

export interface EastmoneyAnnouncementsOptions {
  ticker: string;
  limit?: number | undefined;
  page?: number | undefined;
  category?: AnnouncementCategory | undefined;
  fetchImpl?: typeof fetch | undefined;
  rateLimiter?: PerHostRateLimiter | undefined;
  minIntervalMs?: number | undefined;
  timeoutMs?: number | undefined;
  signal?: AbortSignal | undefined;
  now?: (() => string) | undefined;
}

export interface EastmoneyAnnouncementItem {
  artCode: string;
  title: string;
  noticeDate: string;
  publishedAt: string | null;
  categories: string[];
  url: string;
}

export interface EastmoneyAnnouncementsCoverage {
  source: typeof EASTMONEY_ANNOUNCEMENTS_SOURCE;
  requestedLimit: number;
  requestedPage: number;
  returnedItems: number;
  droppedMalformedRows: number;
  empty: boolean;
  gaps: EastmoneyAnnouncementsGap[];
}

export interface EastmoneyAnnouncementsResult {
  provider: "eastmoney";
  market: EastmoneyFundamentalsMarket;
  ticker: string;
  securityCode: string;
  category: AnnouncementCategory;
  page: number;
  limit: number;
  totalHits: number | null;
  items: EastmoneyAnnouncementItem[];
  asOf: string;
  sourceUrl: string;
  coverage: EastmoneyAnnouncementsCoverage;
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

function parseDateOnly(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  const match = DATE_PREFIX_PATTERN.exec(trimmed);
  if (!match?.[1] || !match[2] || !match[3]) {
    return null;
  }
  if (!isValidCalendarDate(match[1], match[2], match[3])) {
    return null;
  }
  return `${match[1]}-${match[2]}-${match[3]}`;
}

function parsePublishedAt(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  const match = DATETIME_PATTERN.exec(trimmed);
  if (!match?.[1] || !match[2] || !match[3] || !match[4] || !match[5] || !match[6]) {
    return null;
  }
  if (!isValidCalendarDate(match[1], match[2], match[3])) {
    return null;
  }
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  return `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}:${match[6]}`;
}

function parseFiniteNumber(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || trimmed === "-" || trimmed === "--") {
      return null;
    }
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

function sanitizeText(raw: unknown, maxLength: number): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const cleaned = raw.replace(UNSAFE_TEXT_CHARS_PATTERN, "").trim();
  if (cleaned.length === 0) {
    return null;
  }
  return cleaned.slice(0, maxLength);
}

function resolveCnHkSymbol(
  ticker: string,
  source: string,
): {
  normalized: NormalizedSymbol;
  market: EastmoneyFundamentalsMarket;
  securityCode: string;
} {
  const normalized = normalizeSymbol(ticker);
  if (normalized.market !== "a_share" && normalized.market !== "hk_equity") {
    throw new DataSourceError({
      source,
      message: `Eastmoney ${source === EASTMONEY_FUNDAMENTALS_SOURCE ? "fundamentals" : "announcements"} only supports A-share and HK equity symbols, got "${normalized.canonical}" (${normalized.market}).`,
      guidance:
        "东方财富基本面与公告仅支持 A 股（沪深京）与港股标的（如 600519.SH、000001.SZ、835185.BJ、0700.HK）；美股、加密货币与指数不支持此工具。",
    });
  }
  if (!BASE_CODE_PATTERN.test(normalized.baseCode)) {
    throw new DataSourceError({
      source,
      message: `Invalid Eastmoney security code "${normalized.baseCode}" derived from "${normalized.canonical}".`,
      guidance: "证券代码格式异常，请检查输入代码。",
    });
  }
  return {
    normalized,
    market: normalized.market,
    securityCode: normalized.baseCode,
  };
}

function validatePeriods(periods: number | undefined): number {
  const resolved = periods ?? DEFAULT_FUNDAMENTALS_PERIODS;
  if (
    typeof resolved !== "number" ||
    !Number.isInteger(resolved) ||
    resolved < MIN_FUNDAMENTALS_PERIODS ||
    resolved > MAX_FUNDAMENTALS_PERIODS
  ) {
    throw new DataSourceError({
      source: EASTMONEY_FUNDAMENTALS_SOURCE,
      message: `Invalid periods "${String(periods)}". Expected an integer between ${MIN_FUNDAMENTALS_PERIODS} and ${MAX_FUNDAMENTALS_PERIODS}.`,
      guidance: `periods 参数必须为 ${MIN_FUNDAMENTALS_PERIODS} 至 ${MAX_FUNDAMENTALS_PERIODS} 之间的整数。`,
    });
  }
  return resolved;
}

function validateAnnouncementsLimit(limit: number | undefined): number {
  const resolved = limit ?? DEFAULT_ANNOUNCEMENTS_LIMIT;
  if (
    typeof resolved !== "number" ||
    !Number.isInteger(resolved) ||
    resolved < MIN_ANNOUNCEMENTS_LIMIT ||
    resolved > MAX_ANNOUNCEMENTS_LIMIT
  ) {
    throw new DataSourceError({
      source: EASTMONEY_ANNOUNCEMENTS_SOURCE,
      message: `Invalid announcements limit "${String(limit)}". Expected an integer between ${MIN_ANNOUNCEMENTS_LIMIT} and ${MAX_ANNOUNCEMENTS_LIMIT}.`,
      guidance: `limit 参数必须为 ${MIN_ANNOUNCEMENTS_LIMIT} 至 ${MAX_ANNOUNCEMENTS_LIMIT} 之间的整数。`,
    });
  }
  return resolved;
}

function validateAnnouncementsPage(page: number | undefined): number {
  const resolved = page ?? DEFAULT_ANNOUNCEMENTS_PAGE;
  if (
    typeof resolved !== "number" ||
    !Number.isInteger(resolved) ||
    resolved < MIN_ANNOUNCEMENTS_PAGE ||
    resolved > MAX_ANNOUNCEMENTS_PAGE
  ) {
    throw new DataSourceError({
      source: EASTMONEY_ANNOUNCEMENTS_SOURCE,
      message: `Invalid announcements page "${String(page)}". Expected an integer between ${MIN_ANNOUNCEMENTS_PAGE} and ${MAX_ANNOUNCEMENTS_PAGE}.`,
      guidance: `page 参数必须为 ${MIN_ANNOUNCEMENTS_PAGE} 至 ${MAX_ANNOUNCEMENTS_PAGE} 之间的整数。`,
    });
  }
  return resolved;
}

function validateAnnouncementCategory(
  category: AnnouncementCategory | undefined,
): AnnouncementCategory {
  const resolved = category ?? "all";
  if (!ANNOUNCEMENT_CATEGORIES.includes(resolved)) {
    throw new DataSourceError({
      source: EASTMONEY_ANNOUNCEMENTS_SOURCE,
      message: `Invalid announcement category "${String(category)}".`,
      guidance: 'category 参数仅支持 "all"、"financial_report"、"major_event" 或 "financing"。',
    });
  }
  return resolved;
}

function parseJsonObject(rawText: string, source: string, label: string): Record<string, unknown> {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    throw new DataSourceError({
      source,
      message: `Eastmoney ${label} returned an empty response body.`,
      guidance: "东方财富接口返回空响应（可能触发风控或网络中断），请稍后重试。",
    });
  }
  if (trimmed.startsWith("<") || HTML_RESPONSE_PATTERN.test(trimmed)) {
    throw new DataSourceError({
      source,
      message: `Eastmoney ${label} returned an HTML/anti-bot response instead of JSON.`,
      guidance: "东方财富接口返回 HTML 页面（疑似触发风控/反爬拦截），请降低请求频率后重试。",
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (cause) {
    throw new DataSourceError({
      source,
      message: `Eastmoney ${label} returned invalid JSON: ${cause instanceof Error ? cause.message : String(cause)}`,
      guidance: "东方财富接口返回非 JSON 内容（可能触发风控/反爬），请稍后重试。",
      cause,
    });
  }
  if (!isRecord(parsed)) {
    throw new DataSourceError({
      source,
      message: `Eastmoney ${label} returned a non-object JSON payload.`,
      guidance: "东方财富接口返回结构异常，请稍后重试。",
    });
  }
  return parsed;
}

function parseDatacenterRows(
  rawText: string,
  source: string,
  label: string,
): { empty: boolean; rows: unknown[] } {
  const parsed = parseJsonObject(rawText, source, label);
  if (typeof parsed.code !== "number" || !Number.isFinite(parsed.code)) {
    throw new DataSourceError({
      source,
      message: `Eastmoney ${label} response is missing a valid numeric code.`,
      guidance: "东方财富数据中心响应缺少有效状态码，请稍后重试。",
    });
  }
  if (parsed.code === EASTMONEY_EMPTY_RESULT_CODE) {
    return { empty: true, rows: [] };
  }
  if (parsed.code !== 0) {
    throw new DataSourceError({
      source,
      message: `Eastmoney ${label} rejected request with code=${parsed.code}.`,
      guidance: `东方财富数据中心返回错误码 code=${parsed.code}（疑似触发风控、限流或标的不可用），请稍后重试。`,
    });
  }
  if (parsed.result === null || parsed.result === undefined) {
    return { empty: true, rows: [] };
  }
  if (!isRecord(parsed.result)) {
    throw new DataSourceError({
      source,
      message: `Eastmoney ${label} response result field is not an object.`,
      guidance: "东方财富数据中心返回数据结构异常，请稍后重试。",
    });
  }
  const data = parsed.result.data;
  if (data === null || data === undefined) {
    return { empty: true, rows: [] };
  }
  if (!Array.isArray(data)) {
    throw new DataSourceError({
      source,
      message: `Eastmoney ${label} response result.data field is not an array.`,
      guidance: "东方财富数据中心返回数据列表结构异常，请稍后重试。",
    });
  }
  return { empty: data.length === 0, rows: data };
}

export function buildEastmoneyFundamentalsUrl(
  market: EastmoneyFundamentalsMarket,
  securityCode: string,
  periods: number,
): string {
  const params = new URLSearchParams({
    reportName:
      market === "a_share" ? "RPT_F10_FINANCE_MAINFINADATA" : "RPT_HKF10_FN_MAININDICATOR",
    columns: "ALL",
    filter: `(SECURITY_CODE="${securityCode}")`,
    pageNumber: "1",
    pageSize: String(periods),
    sortTypes: "-1",
    sortColumns: "REPORT_DATE",
    source: market === "a_share" ? "HSF10" : "F10",
    client: "PC",
  });
  return `${EASTMONEY_DATACENTER_URL}?${params.toString()}`;
}

export function buildEastmoneyForecastUrl(securityCode: string): string {
  const params = new URLSearchParams({
    reportName: "RPT_PUBLIC_OP_NEWPREDICT",
    columns: "ALL",
    filter: `(SECURITY_CODE="${securityCode}")`,
    pageNumber: "1",
    pageSize: String(MAX_FORECAST_ITEMS),
    sortTypes: "-1",
    sortColumns: "REPORT_DATE",
    source: "WEB",
    client: "WEB",
  });
  return `${EASTMONEY_DATACENTER_URL}?${params.toString()}`;
}

export function buildEastmoneyAnnouncementsUrl(
  market: EastmoneyFundamentalsMarket,
  securityCode: string,
  limit: number,
  page: number,
  category: AnnouncementCategory,
): string {
  const fNode = market === "hk_equity" ? "0" : CATEGORY_TO_F_NODE[category];
  const params = new URLSearchParams({
    sr: "-1",
    page_size: String(limit),
    page_index: String(page),
    ann_type: market === "a_share" ? "SHA,CYB,SZA,BJA" : "H",
    client_source: "web",
    stock_list: securityCode,
    f_node: fNode,
    s_node: "0",
  });
  return `${EASTMONEY_ANNOUNCEMENTS_URL}?${params.toString()}`;
}

function parseASharePeriodRow(
  rawRow: unknown,
  expectedCode: string,
): {
  period: EastmoneyFundamentalsPeriod;
  name: string | null;
  currency: string | null;
} | null {
  if (!isRecord(rawRow)) {
    return null;
  }
  const rowCode = typeof rawRow.SECURITY_CODE === "string" ? rawRow.SECURITY_CODE.trim() : "";
  if (rowCode !== expectedCode) {
    return null;
  }
  const reportDate = parseDateOnly(rawRow.REPORT_DATE);
  if (reportDate === null) {
    return null;
  }

  const currency =
    typeof rawRow.CURRENCY === "string" && rawRow.CURRENCY.trim().length > 0
      ? rawRow.CURRENCY.trim().toUpperCase()
      : null;

  return {
    name: sanitizeText(rawRow.SECURITY_NAME_ABBR, MAX_NAME_LENGTH),
    currency,
    period: {
      reportDate,
      reportType: sanitizeText(
        rawRow.REPORT_TYPE ?? rawRow.REPORT_DATE_NAME,
        MAX_REPORT_TYPE_LENGTH,
      ),
      noticeDate: parseDateOnly(rawRow.NOTICE_DATE),
      revenue: parseFiniteNumber(rawRow.TOTALOPERATEREVE),
      revenueYoY: parseFiniteNumber(rawRow.TOTALOPERATEREVETZ),
      netProfit: parseFiniteNumber(rawRow.PARENTNETPROFIT),
      netProfitYoY: parseFiniteNumber(rawRow.PARENTNETPROFITTZ),
      deductedNetProfit: parseFiniteNumber(rawRow.KCFJCXSYJLR),
      deductedNetProfitYoY: parseFiniteNumber(rawRow.KCFJCXSYJLRTZ),
      epsBasic: parseFiniteNumber(rawRow.EPSJB),
      epsDiluted: parseFiniteNumber(rawRow.EPSXS),
      epsDeducted: parseFiniteNumber(rawRow.EPSKCJB),
      bvps: parseFiniteNumber(rawRow.BPS),
      ocfPerShare: parseFiniteNumber(rawRow.MGJYXJJE),
      capitalReservePerShare: parseFiniteNumber(rawRow.MGZBGJ),
      undistributedProfitPerShare: parseFiniteNumber(rawRow.MGWFPLR),
      roeWeighted: parseFiniteNumber(rawRow.ROEJQ),
      roeDiluted: parseFiniteNumber(rawRow.ROEKCJQ),
      roa: parseFiniteNumber(rawRow.ZZCJLL),
      grossMargin: parseFiniteNumber(rawRow.XSMLL),
      netMargin: parseFiniteNumber(rawRow.XSJLL),
      debtToAssetRatio: parseFiniteNumber(rawRow.ZCFZL),
      currentRatio: parseFiniteNumber(rawRow.LD),
      quickRatio: parseFiniteNumber(rawRow.SD),
      equityMultiplier: parseFiniteNumber(rawRow.QYCS),
      operatingCashFlowToRevenue: parseFiniteNumber(rawRow.JYXJLYYSR),
      operatingCashFlowToNetProfit: parseFiniteNumber(rawRow.JYXJLJLR),
      inventoryTurnoverDays: parseFiniteNumber(rawRow.CHZZTS),
      receivablesTurnoverDays: parseFiniteNumber(rawRow.YSZKZZTS),
    },
  };
}

function parseHkPeriodRow(
  rawRow: unknown,
  expectedCode: string,
): {
  period: EastmoneyFundamentalsPeriod;
  name: string | null;
} | null {
  if (!isRecord(rawRow)) {
    return null;
  }
  const rowCode = typeof rawRow.SECURITY_CODE === "string" ? rawRow.SECURITY_CODE.trim() : "";
  if (rowCode !== expectedCode) {
    return null;
  }
  const reportDate = parseDateOnly(rawRow.REPORT_DATE);
  if (reportDate === null) {
    return null;
  }

  return {
    name: sanitizeText(rawRow.SECURITY_NAME_ABBR, MAX_NAME_LENGTH),
    period: {
      reportDate,
      reportType: sanitizeText(rawRow.REPORT_TYPE ?? rawRow.DATE_TYPE_CODE, MAX_REPORT_TYPE_LENGTH),
      noticeDate: parseDateOnly(rawRow.NOTICE_DATE),
      revenue: parseFiniteNumber(rawRow.OPERATE_INCOME),
      revenueYoY: parseFiniteNumber(rawRow.OPERATE_INCOME_YOY),
      netProfit: parseFiniteNumber(rawRow.HOLDER_PROFIT),
      netProfitYoY: parseFiniteNumber(rawRow.HOLDER_PROFIT_YOY),
      deductedNetProfit: null,
      deductedNetProfitYoY: null,
      epsBasic: parseFiniteNumber(rawRow.BASIC_EPS),
      epsDiluted: parseFiniteNumber(rawRow.DILUTED_EPS),
      epsDeducted: null,
      bvps: parseFiniteNumber(rawRow.BPS),
      ocfPerShare: parseFiniteNumber(rawRow.PER_NETCASH_OPERATE),
      capitalReservePerShare: null,
      undistributedProfitPerShare: null,
      roeWeighted: parseFiniteNumber(rawRow.ROE_AVG ?? rawRow.ROE_YEARLY),
      roeDiluted: parseFiniteNumber(rawRow.ROE_YEARLY),
      roa: parseFiniteNumber(rawRow.ROA),
      grossMargin: parseFiniteNumber(rawRow.GROSS_PROFIT_RATIO),
      netMargin: parseFiniteNumber(rawRow.NET_PROFIT_RATIO),
      debtToAssetRatio: parseFiniteNumber(rawRow.DEBT_ASSET_RATIO),
      currentRatio: parseFiniteNumber(rawRow.CURRENT_RATIO),
      quickRatio: null,
      equityMultiplier: null,
      operatingCashFlowToRevenue: parseFiniteNumber(rawRow.OCF_SALES),
      operatingCashFlowToNetProfit: null,
      inventoryTurnoverDays: null,
      receivablesTurnoverDays: null,
    },
  };
}

function parseForecastRow(rawRow: unknown, expectedCode: string): EastmoneyForecastItem | null {
  if (!isRecord(rawRow)) {
    return null;
  }
  const rowCode = typeof rawRow.SECURITY_CODE === "string" ? rawRow.SECURITY_CODE.trim() : "";
  if (rowCode !== expectedCode) {
    return null;
  }
  const reportDate = parseDateOnly(rawRow.REPORT_DATE);
  if (reportDate === null) {
    return null;
  }

  return {
    reportDate,
    noticeDate: parseDateOnly(rawRow.NOTICE_DATE),
    metricName: sanitizeText(rawRow.PREDICT_FINANCE, MAX_METRIC_NAME_LENGTH),
    forecastType: sanitizeText(rawRow.PREDICT_TYPE, MAX_FORECAST_TYPE_LENGTH),
    lowerAmount: parseFiniteNumber(rawRow.PREDICT_AMT_LOWER),
    upperAmount: parseFiniteNumber(rawRow.PREDICT_AMT_UPPER),
    lowerChangePct: parseFiniteNumber(rawRow.ADD_AMP_LOWER),
    upperChangePct: parseFiniteNumber(rawRow.ADD_AMP_UPPER),
    summary: sanitizeText(rawRow.PREDICT_CONTENT, MAX_FORECAST_SUMMARY_LENGTH),
  };
}

function pushUniqueGap<T extends string>(gaps: T[], gap: T): void {
  if (!gaps.includes(gap)) {
    gaps.push(gap);
  }
}

export async function fetchEastmoneyFundamentals(
  options: EastmoneyFundamentalsOptions,
): Promise<EastmoneyFundamentalsResult> {
  const { normalized, market, securityCode } = resolveCnHkSymbol(
    options.ticker,
    EASTMONEY_FUNDAMENTALS_SOURCE,
  );
  const requestedPeriods = validatePeriods(options.periods);
  const includeForecast = options.includeForecast !== false;
  const sourceUrl = expectedMarketUrl("eastmoney", normalized, "fundamentals");
  const requestUrl = buildEastmoneyFundamentalsUrl(market, securityCode, requestedPeriods);

  const rawText = await safeFetchText(requestUrl, {
    source: EASTMONEY_FUNDAMENTALS_SOURCE,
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

  const mainParsed = parseDatacenterRows(rawText, EASTMONEY_FUNDAMENTALS_SOURCE, "fundamentals");
  const asOf = options.now?.() ?? new Date().toISOString();
  const valuationCurrency: "CNY" | "HKD" = market === "hk_equity" ? "HKD" : "CNY";
  const gaps: EastmoneyFundamentalsGap[] = [];

  let name: string | null = null;
  let droppedMalformedRows = 0;
  let allAShareRowsConfirmedCny = true;
  const periodByDate = new Map<string, EastmoneyFundamentalsPeriod>();

  for (const rawRow of mainParsed.rows) {
    if (market === "a_share") {
      const parsed = parseASharePeriodRow(rawRow, securityCode);
      if (parsed === null) {
        droppedMalformedRows += 1;
        continue;
      }
      if (name === null && parsed.name !== null) {
        name = parsed.name;
      }
      if (parsed.currency !== "CNY") {
        allAShareRowsConfirmedCny = false;
      }
      if (!periodByDate.has(parsed.period.reportDate)) {
        periodByDate.set(parsed.period.reportDate, parsed.period);
      }
    } else {
      const parsed = parseHkPeriodRow(rawRow, securityCode);
      if (parsed === null) {
        droppedMalformedRows += 1;
        continue;
      }
      if (name === null && parsed.name !== null) {
        name = parsed.name;
      }
      if (!periodByDate.has(parsed.period.reportDate)) {
        periodByDate.set(parsed.period.reportDate, parsed.period);
      }
    }
  }

  const periods = Array.from(periodByDate.values())
    .sort((a, b) => b.reportDate.localeCompare(a.reportDate))
    .slice(0, requestedPeriods);

  if (mainParsed.empty) {
    pushUniqueGap(gaps, "empty_result");
  } else if (periods.length === 0) {
    pushUniqueGap(gaps, "all_rows_malformed");
  }

  let reportingCurrency: "CNY" | null;
  if (market === "hk_equity") {
    reportingCurrency = null;
    pushUniqueGap(gaps, "reporting_currency_unverified");
    pushUniqueGap(gaps, "forecast_not_supported_for_hk");
  } else if (periods.length > 0 && allAShareRowsConfirmedCny) {
    reportingCurrency = "CNY";
  } else {
    reportingCurrency = null;
    pushUniqueGap(gaps, "reporting_currency_unverified");
  }

  const forecasts: EastmoneyForecastItem[] = [];
  if (market === "a_share" && includeForecast) {
    if (options.signal?.aborted) {
      throw new DataSourceError({
        source: EASTMONEY_FUNDAMENTALS_SOURCE,
        message: "Eastmoney fundamentals forecast request was cancelled before execution.",
        guidance: "请求已取消，请重新发起查询。",
        cause: options.signal.reason,
      });
    }
    try {
      const forecastUrl = buildEastmoneyForecastUrl(securityCode);
      const forecastText = await safeFetchText(forecastUrl, {
        source: EASTMONEY_FUNDAMENTALS_SOURCE,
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
      const forecastParsed = parseDatacenterRows(
        forecastText,
        EASTMONEY_FUNDAMENTALS_SOURCE,
        "earnings forecast",
      );
      for (const rawRow of forecastParsed.rows) {
        const parsed = parseForecastRow(rawRow, securityCode);
        if (parsed === null) {
          droppedMalformedRows += 1;
          continue;
        }
        forecasts.push(parsed);
        if (forecasts.length >= MAX_FORECAST_ITEMS) {
          break;
        }
      }
      if (forecasts.length === 0) {
        pushUniqueGap(gaps, "forecast_empty");
      }
    } catch (error) {
      if (options.signal?.aborted) {
        throw error instanceof DataSourceError
          ? error
          : new DataSourceError({
              source: EASTMONEY_FUNDAMENTALS_SOURCE,
              message: "Eastmoney fundamentals forecast request was cancelled.",
              guidance: "请求已取消，请重新发起查询。",
              cause: error,
            });
      }
      pushUniqueGap(gaps, "forecast_unavailable");
    }
  }

  const empty = periods.length === 0;

  return {
    provider: "eastmoney",
    market,
    ticker: normalized.canonical,
    securityCode,
    name,
    reportingCurrency,
    valuationCurrency,
    periods,
    forecasts,
    asOf,
    sourceUrl,
    coverage: {
      source: EASTMONEY_FUNDAMENTALS_SOURCE,
      requestedPeriods,
      returnedPeriods: periods.length,
      returnedForecasts: forecasts.length,
      droppedMalformedRows,
      empty,
      gaps,
    },
  };
}

function parseAnnouncementCategories(rawColumns: unknown): string[] {
  if (!Array.isArray(rawColumns)) {
    return [];
  }
  const seen = new Set<string>();
  const categories: string[] = [];
  for (const col of rawColumns) {
    if (!isRecord(col)) {
      continue;
    }
    const label = sanitizeText(col.column_name, MAX_ANNOUNCEMENT_CATEGORY_LENGTH);
    if (label !== null && !seen.has(label)) {
      seen.add(label);
      categories.push(label);
      if (categories.length >= MAX_ANNOUNCEMENT_CATEGORIES) {
        break;
      }
    }
  }
  return categories;
}

function rowMatchesSecurityCode(rawRow: Record<string, unknown>, expectedCode: string): boolean {
  if (!Array.isArray(rawRow.codes) || rawRow.codes.length === 0) {
    return true;
  }
  for (const entry of rawRow.codes) {
    if (isRecord(entry) && typeof entry.stock_code === "string") {
      if (entry.stock_code.trim() === expectedCode) {
        return true;
      }
    }
  }
  return false;
}

function parseAnnouncementRow(
  rawRow: unknown,
  expectedCode: string,
): EastmoneyAnnouncementItem | null {
  if (!isRecord(rawRow)) {
    return null;
  }
  if (!rowMatchesSecurityCode(rawRow, expectedCode)) {
    return null;
  }
  const artCode = typeof rawRow.art_code === "string" ? rawRow.art_code.trim() : "";
  if (!ART_CODE_PATTERN.test(artCode)) {
    return null;
  }
  const title = sanitizeText(rawRow.title_ch ?? rawRow.title, MAX_ANNOUNCEMENT_TITLE_LENGTH);
  if (title === null) {
    return null;
  }
  const noticeDate = parseDateOnly(rawRow.notice_date);
  if (noticeDate === null) {
    return null;
  }
  const publishedAt = parsePublishedAt(rawRow.display_time);
  const categories = parseAnnouncementCategories(rawRow.columns);
  const url = `https://data.eastmoney.com/notices/detail/${expectedCode}/${artCode}.html`;

  return {
    artCode,
    title,
    noticeDate,
    publishedAt,
    categories,
    url,
  };
}

export async function fetchEastmoneyAnnouncements(
  options: EastmoneyAnnouncementsOptions,
): Promise<EastmoneyAnnouncementsResult> {
  const { normalized, market, securityCode } = resolveCnHkSymbol(
    options.ticker,
    EASTMONEY_ANNOUNCEMENTS_SOURCE,
  );
  const limit = validateAnnouncementsLimit(options.limit);
  const page = validateAnnouncementsPage(options.page);
  const category = validateAnnouncementCategory(options.category);
  const sourceUrl = expectedMarketUrl("eastmoney", normalized, "announcements");
  const requestUrl = buildEastmoneyAnnouncementsUrl(market, securityCode, limit, page, category);

  const rawText = await safeFetchText(requestUrl, {
    source: EASTMONEY_ANNOUNCEMENTS_SOURCE,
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

  const payload = parseJsonObject(rawText, EASTMONEY_ANNOUNCEMENTS_SOURCE, "announcements");
  const asOf = options.now?.() ?? new Date().toISOString();
  const gaps: EastmoneyAnnouncementsGap[] = ["full_text_unavailable"];

  if (market === "hk_equity" && category !== "all") {
    pushUniqueGap(gaps, "category_filter_ignored_for_hk");
  }

  if (payload.success === 0 || payload.success === false) {
    throw new DataSourceError({
      source: EASTMONEY_ANNOUNCEMENTS_SOURCE,
      message: `Eastmoney announcements rejected request (success=${String(payload.success)}).`,
      guidance: "东方财富公告接口返回失败状态，请稍后重试。",
    });
  }

  if (payload.data === null || payload.data === undefined) {
    pushUniqueGap(gaps, "empty_result");
    return {
      provider: "eastmoney",
      market,
      ticker: normalized.canonical,
      securityCode,
      category,
      page,
      limit,
      totalHits: 0,
      items: [],
      asOf,
      sourceUrl,
      coverage: {
        source: EASTMONEY_ANNOUNCEMENTS_SOURCE,
        requestedLimit: limit,
        requestedPage: page,
        returnedItems: 0,
        droppedMalformedRows: 0,
        empty: true,
        gaps,
      },
    };
  }

  if (!isRecord(payload.data)) {
    throw new DataSourceError({
      source: EASTMONEY_ANNOUNCEMENTS_SOURCE,
      message: "Eastmoney announcements response data field is not an object.",
      guidance: "东方财富公告接口返回数据结构异常，请稍后重试。",
    });
  }

  const rawTotalHits = parseFiniteNumber(payload.data.total_hits);
  const totalHits =
    rawTotalHits !== null && Number.isInteger(rawTotalHits) && rawTotalHits >= 0
      ? rawTotalHits
      : null;

  const rawList = payload.data.list;
  if (rawList === null || rawList === undefined) {
    pushUniqueGap(gaps, "empty_result");
    return {
      provider: "eastmoney",
      market,
      ticker: normalized.canonical,
      securityCode,
      category,
      page,
      limit,
      totalHits,
      items: [],
      asOf,
      sourceUrl,
      coverage: {
        source: EASTMONEY_ANNOUNCEMENTS_SOURCE,
        requestedLimit: limit,
        requestedPage: page,
        returnedItems: 0,
        droppedMalformedRows: 0,
        empty: true,
        gaps,
      },
    };
  }

  if (!Array.isArray(rawList)) {
    throw new DataSourceError({
      source: EASTMONEY_ANNOUNCEMENTS_SOURCE,
      message: "Eastmoney announcements response data.list field is not an array.",
      guidance: "东方财富公告接口返回公告列表字段异常，请稍后重试。",
    });
  }

  if (rawList.length === 0) {
    pushUniqueGap(gaps, "empty_result");
    return {
      provider: "eastmoney",
      market,
      ticker: normalized.canonical,
      securityCode,
      category,
      page,
      limit,
      totalHits,
      items: [],
      asOf,
      sourceUrl,
      coverage: {
        source: EASTMONEY_ANNOUNCEMENTS_SOURCE,
        requestedLimit: limit,
        requestedPage: page,
        returnedItems: 0,
        droppedMalformedRows: 0,
        empty: true,
        gaps,
      },
    };
  }

  const items: EastmoneyAnnouncementItem[] = [];
  const seenArtCodes = new Set<string>();
  let droppedMalformedRows = 0;

  for (const rawRow of rawList) {
    const parsed = parseAnnouncementRow(rawRow, securityCode);
    if (parsed === null) {
      droppedMalformedRows += 1;
      continue;
    }
    if (seenArtCodes.has(parsed.artCode)) {
      continue;
    }
    seenArtCodes.add(parsed.artCode);
    items.push(parsed);
    if (items.length >= limit) {
      break;
    }
  }

  const empty = items.length === 0;
  if (empty) {
    pushUniqueGap(gaps, "all_rows_malformed");
  }

  return {
    provider: "eastmoney",
    market,
    ticker: normalized.canonical,
    securityCode,
    category,
    page,
    limit,
    totalHits,
    items,
    asOf,
    sourceUrl,
    coverage: {
      source: EASTMONEY_ANNOUNCEMENTS_SOURCE,
      requestedLimit: limit,
      requestedPage: page,
      returnedItems: items.length,
      droppedMalformedRows,
      empty,
      gaps,
    },
  };
}

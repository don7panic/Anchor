import { type MarketSearchResult, marketSearchResultSchema } from "@anchor/shared";
import { DataSourceError } from "./data-source-error.js";
import {
  type ParquetPriceRow,
  ParquetPriceStore,
  computeRangeStartDate,
} from "./parquet-price-store.js";
import type { PerHostRateLimiter } from "./rate-limiter.js";
import { safeFetchJson, safeFetchText } from "./safe-fetch.js";
import { type NormalizedSymbol, expectedMarketUrl, normalizeSymbol } from "./symbol-normalizer.js";
import {
  type BarStatus,
  type YahooAdjustedHistory,
  type YahooPriceHistoryResult,
  type YahooPriceInterval,
  type YahooPriceRange,
  type YahooQuoteResult,
  observationsPerYear,
} from "./yahoo.js";

export type CnHkProviderId = "tencent" | "eastmoney";

export const EASTMONEY_SEARCH_SOURCE_URL = "https://quote.eastmoney.com/center/";

const MAX_TENCENT_PAGES = 12;
const TENCENT_PAGE_SIZE = 500;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TENCENT_A_SHARE_TIME_RE = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/;
const TENCENT_HK_TIME_RE = /^(\d{4})\/(\d{2})\/(\d{2})\s+(\d{2}):(\d{2}):(\d{2})$/;

const EASTMONEY_KLT_BY_INTERVAL: Partial<Record<YahooPriceInterval, number>> = {
  "1d": 101,
  "1wk": 102,
  "1mo": 103,
};

const EXCHANGE_CLOSE_MINUTES: Record<"a_share" | "hk_equity", number> = {
  a_share: 15 * 60 + 5, // 15:05 Asia/Shanghai (15:00 close + 5m buffer)
  hk_equity: 16 * 60 + 5, // 16:05 Asia/Hong_Kong (16:00 close + 5m buffer)
};

export interface CnHkProviderOptions {
  signal?: AbortSignal | undefined;
  now?: (() => Date) | undefined;
  timeoutMs?: number | undefined;
  fetchImpl?: typeof fetch | undefined;
  rateLimiter?: PerHostRateLimiter | undefined;
  skipRateLimit?: boolean | undefined;
  minIntervalMs?: number | undefined;
}

export interface CnHkPriceHistoryOptions extends CnHkProviderOptions {
  range?: YahooPriceRange | undefined;
  interval?: YahooPriceInterval | undefined;
  parquetCacheDir?: string | null | undefined;
  parquetFreshnessMs?: number | undefined;
}

export interface EastmoneySearchOptions extends CnHkProviderOptions {
  count?: number | undefined;
}

export interface CnHkQuoteResult extends YahooQuoteResult {
  provider: CnHkProviderId;
  upstreamSymbol: string;
}

export interface CnHkPriceHistoryResult extends YahooPriceHistoryResult {
  provider: CnHkProviderId;
  upstreamSymbol: string;
  volumeUnit: "shares";
}

export interface ExchangeCutoffState {
  todayExchangeDate: string;
  cutoffClosed: boolean;
}

interface RawBar {
  open: number | null;
  high: number | null;
  low: number | null;
  close: number;
  volume: number | null;
}

interface PricePoint extends RawBar {
  adjclose: number | null;
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0 || trimmed === "-") {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function toFinitePositive(value: unknown): number | null {
  const num = toFiniteNumber(value);
  return num !== null && num > 0 ? num : null;
}

function addCalendarDays(isoDate: string, deltaDays: number): string {
  const parsed = new Date(`${isoDate}T00:00:00.000Z`);
  parsed.setUTCDate(parsed.getUTCDate() + deltaDays);
  return parsed.toISOString().slice(0, 10);
}

function normalizeIsoDate(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim().slice(0, 10);
  if (!ISO_DATE_RE.test(trimmed)) {
    return null;
  }
  const parsed = new Date(`${trimmed}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trimmed) {
    return null;
  }
  return trimmed;
}

export function resolveExchangeCutoffState(
  market: "a_share" | "hk_equity",
  now: Date,
): ExchangeCutoffState {
  const timeZone = market === "a_share" ? "Asia/Shanghai" : "Asia/Hong_Kong";
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);

  let year = "1970";
  let month = "01";
  let day = "01";
  let weekday = "";
  let hour = 0;
  let minute = 0;

  for (const part of parts) {
    switch (part.type) {
      case "year":
        year = part.value;
        break;
      case "month":
        month = part.value;
        break;
      case "day":
        day = part.value;
        break;
      case "weekday":
        weekday = part.value;
        break;
      case "hour":
        hour = Number(part.value);
        break;
      case "minute":
        minute = Number(part.value);
        break;
    }
  }

  const todayExchangeDate = `${year}-${month}-${day}`;
  const isWeekend = weekday === "Sat" || weekday === "Sun";
  const minutesOfDay = hour * 60 + minute;
  const cutoffClosed = isWeekend || minutesOfDay >= EXCHANGE_CLOSE_MINUTES[market];

  return { todayExchangeDate, cutoffClosed };
}

function barStatus(
  date: string,
  latest: string,
  cutoffDate: string,
  cutoffClosed: boolean,
  interval: YahooPriceInterval,
): BarStatus {
  if (date > cutoffDate) return "unknown";
  if (date < latest && latest <= cutoffDate) return "final";
  if (interval !== "1d") return "unknown";
  if (date < cutoffDate || cutoffClosed) return "provisional";
  return "incomplete";
}

function normalizeVolumeToShares(
  rawVolume: number | null,
  market: "a_share" | "hk_equity",
): number | null {
  if (rawVolume === null || rawVolume < 0) {
    return null;
  }
  return market === "a_share" ? rawVolume * 100 : rawVolume;
}

function buildSafeFetchOptions(
  source: string,
  options: CnHkProviderOptions,
  encoding: "utf-8" | "gb18030" = "utf-8",
) {
  return {
    source,
    encoding,
    timeoutMs: options.timeoutMs,
    signal: options.signal,
    fetchImpl: options.fetchImpl,
    rateLimiter: options.rateLimiter,
    skipRateLimit: options.skipRateLimit,
    minIntervalMs: options.minIntervalMs,
  };
}

function assertCnHkMarket(
  normalized: NormalizedSymbol,
  provider: CnHkProviderId,
  source: string,
): "a_share" | "hk_equity" {
  if (normalized.market === "a_share" || normalized.market === "hk_equity") {
    return normalized.market;
  }
  throw new DataSourceError({
    source,
    message: `${provider} provider does not support market "${normalized.market}" (${normalized.canonical}).`,
    guidance: `${provider === "tencent" ? "腾讯" : "东方财富"}行情仅支持 A 股与港股标的，请切换其他数据源。`,
  });
}

function codesMatch(returnedCode: string, normalized: NormalizedSymbol): boolean {
  const cleaned = returnedCode.trim().toUpperCase();
  if (cleaned.length === 0) {
    return false;
  }
  if (normalized.market === "hk_equity") {
    const strippedReturned = cleaned.replace(/^0+/, "");
    const strippedExpected = normalized.baseCode.replace(/^0+/, "");
    return strippedReturned.length > 0 && strippedReturned === strippedExpected;
  }
  return cleaned === normalized.baseCode;
}

function parseTencentTimestamp(raw: string | undefined): string | undefined {
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim();
  const aShareMatch = TENCENT_A_SHARE_TIME_RE.exec(trimmed);
  if (aShareMatch) {
    const [, y, m, d, hh, mm, ss] = aShareMatch;
    const parsed = new Date(`${y}-${m}-${d}T${hh}:${mm}:${ss}+08:00`);
    return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : undefined;
  }
  const hkMatch = TENCENT_HK_TIME_RE.exec(trimmed);
  if (hkMatch) {
    const [, y, m, d, hh, mm, ss] = hkMatch;
    const parsed = new Date(`${y}-${m}-${d}T${hh}:${mm}:${ss}+08:00`);
    return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : undefined;
  }
  return undefined;
}

function buildCnHkPriceHistoryResult(params: {
  provider: CnHkProviderId;
  normalized: NormalizedSymbol;
  upstreamSymbol: string;
  range: YahooPriceRange;
  interval: YahooPriceInterval;
  cutoffDate: string;
  cutoffClosed: boolean;
  asOf: string;
  marketTimeKnown: boolean;
  marketSymbolKnown: boolean;
  byDate: Map<string, PricePoint>;
  sortedDates: string[];
}): CnHkPriceHistoryResult {
  const {
    provider,
    normalized,
    upstreamSymbol,
    range,
    interval,
    cutoffDate,
    cutoffClosed,
    asOf,
    marketTimeKnown,
    marketSymbolKnown,
    byDate,
    sortedDates,
  } = params;

  const perYear = observationsPerYear(interval, false);
  const currency = normalized.currency;
  const exchangeTimezone = normalized.exchangeTimezone;
  const instrumentType = "EQUITY";

  const dates: string[] = [];
  const closes: number[] = [];
  const opens: (number | null)[] = [];
  const highs: (number | null)[] = [];
  const lows: (number | null)[] = [];
  const volumes: (number | null)[] = [];

  for (const date of sortedDates) {
    const point = byDate.get(date);
    if (!point) continue;
    dates.push(date);
    closes.push(point.close);
    opens.push(point.open);
    highs.push(point.high);
    lows.push(point.low);
    volumes.push(point.volume);
  }

  const adjusted: YahooAdjustedHistory = {
    ticker: normalized.canonical,
    currency,
    interval,
    perYear,
    exchangeTimezone,
    marketDate: cutoffDate,
    instrumentType,
    priceBasis: "split_dividend_adjusted",
    dates: [],
    closes: [],
    opens: [],
    highs: [],
    lows: [],
    status: [],
    coverage: {
      complete: null,
      missingAdjustedDates: [],
      excludedDates: [],
      missingObservationDates: [],
      possibleGapDates: [],
    },
  };

  const latestClosed =
    sortedDates
      .filter(
        (date) => date < cutoffDate || (date === cutoffDate && (interval !== "1d" || cutoffClosed)),
      )
      .at(-1) ?? "";

  const statusByDate = new Map<string, BarStatus>();

  for (const date of sortedDates) {
    const point = byDate.get(date);
    if (!point) continue;
    const status = barStatus(date, latestClosed, cutoffDate, cutoffClosed, interval);
    statusByDate.set(date, status);

    if (status === "incomplete" || status === "unknown") {
      adjusted.coverage.excludedDates.push(date);
      continue;
    }

    const adjclose = point.adjclose;
    const factor = adjclose !== null && adjclose > 0 ? adjclose / point.close : null;
    const valid = factor !== null && Number.isFinite(factor) && factor > 0;
    const scale = (value: number | null): number | null =>
      valid && value !== null && value > 0 && Number.isFinite(value * factor)
        ? value * factor
        : null;

    adjusted.dates.push(date);
    adjusted.closes.push(valid ? adjclose : null);
    adjusted.opens.push(scale(point.open));
    adjusted.highs.push(scale(point.high));
    adjusted.lows.push(scale(point.low));
    adjusted.status.push(status);

    if (!valid) {
      adjusted.coverage.missingAdjustedDates.push(date);
    }
  }

  if (interval === "1d" && adjusted.dates.length > 1) {
    const seen = new Set(adjusted.dates);
    const first = adjusted.dates[0] as string;
    const last = adjusted.dates.at(-1) as string;
    for (
      let day = new Date(`${first}T00:00:00.000Z`);
      day.toISOString().slice(0, 10) < last;
      day.setUTCDate(day.getUTCDate() + 1)
    ) {
      const date = day.toISOString().slice(0, 10);
      if (!seen.has(date) && day.getUTCDay() !== 0 && day.getUTCDay() !== 6) {
        adjusted.coverage.possibleGapDates.push(date);
      }
    }
  }

  return {
    provider,
    ticker: normalized.canonical,
    upstreamSymbol,
    volumeUnit: "shares",
    marketSymbolKnown,
    range,
    interval,
    currency,
    dates,
    closes,
    opens,
    highs,
    lows,
    volumes,
    perYear,
    priceBasis: "provider_close",
    exchangeTimezone,
    marketDate: cutoffDate,
    instrumentType,
    status: dates.map((date) => statusByDate.get(date) ?? "unknown"),
    adjusted,
    asOf,
    marketTimeKnown,
    sourceUrl: expectedMarketUrl(provider, normalized, "price_history"),
  };
}

async function tryReadParquetCache(params: {
  parquetStore: ParquetPriceStore | undefined;
  provider: CnHkProviderId;
  normalized: NormalizedSymbol;
  upstreamSymbol: string;
  range: YahooPriceRange;
  interval: YahooPriceInterval;
  now: Date;
  fallbackCutoff: ExchangeCutoffState;
}): Promise<CnHkPriceHistoryResult | null> {
  const {
    parquetStore,
    provider,
    normalized,
    upstreamSymbol,
    range,
    interval,
    now,
    fallbackCutoff,
  } = params;

  if (!parquetStore?.isEnabled()) {
    return null;
  }

  try {
    const cached = await parquetStore.readPriceHistory(normalized.canonical, range, now);
    if (!cached) {
      return null;
    }
    if (
      cached.metadata.cutoffClosed === false &&
      fallbackCutoff.cutoffClosed === true &&
      cached.metadata.cutoffDate === fallbackCutoff.todayExchangeDate
    ) {
      return null;
    }

    const byDate = new Map<string, PricePoint>();
    for (const row of cached.rows) {
      byDate.set(row.date, {
        open: row.open,
        high: row.high,
        low: row.low,
        close: row.close,
        volume: row.volume,
        adjclose: row.adj_close,
      });
    }
    const sortedDates = [...byDate.keys()].sort();
    if (sortedDates.length === 0) {
      return null;
    }

    return buildCnHkPriceHistoryResult({
      provider,
      normalized,
      upstreamSymbol,
      range,
      interval,
      cutoffDate: cached.metadata.cutoffDate ?? fallbackCutoff.todayExchangeDate,
      cutoffClosed: cached.metadata.cutoffClosed ?? fallbackCutoff.cutoffClosed,
      asOf: cached.metadata.asOf ?? new Date(cached.updatedAtMs).toISOString(),
      marketTimeKnown: cached.metadata.marketTimeKnown ?? true,
      marketSymbolKnown: cached.metadata.marketSymbolKnown ?? true,
      byDate,
      sortedDates,
    });
  } catch {
    return null;
  }
}

async function tryWriteParquetCache(params: {
  parquetStore: ParquetPriceStore | undefined;
  provider: CnHkProviderId;
  normalized: NormalizedSymbol;
  range: YahooPriceRange;
  now: Date;
  cutoffDate: string;
  cutoffClosed: boolean;
  asOf: string;
  byDate: Map<string, PricePoint>;
  sortedDates: string[];
}): Promise<void> {
  const {
    parquetStore,
    provider,
    normalized,
    range,
    now,
    cutoffDate,
    cutoffClosed,
    asOf,
    byDate,
    sortedDates,
  } = params;

  if (!parquetStore?.isEnabled()) {
    return;
  }

  const parquetRows: ParquetPriceRow[] = sortedDates.flatMap((date) => {
    const point = byDate.get(date);
    if (!point) return [];
    return [
      {
        date,
        open: point.open,
        high: point.high,
        low: point.low,
        close: point.close,
        adj_close: point.adjclose,
        volume: point.volume,
      },
    ];
  });

  try {
    await parquetStore.upsertPriceHistory(normalized.canonical, parquetRows, {
      updatedAt: now,
      metadata: {
        provider,
        priceBasis: "provider_close",
        volumeUnit: "shares",
        ticker: normalized.canonical,
        currency: normalized.currency,
        exchangeTimezone: normalized.exchangeTimezone,
        instrumentType: "EQUITY",
        marketTimeKnown: true,
        marketSymbolKnown: true,
        asOf,
        marketDate: cutoffDate,
        cutoffDate,
        cutoffClosed,
        sessionKnown: true,
        maxCovered: range === "max",
      },
    });
  } catch {
    // Cache write failure must not fail primary market data response.
  }
}

// ============================================================================
// Tencent Quote & History
// ============================================================================

export async function fetchTencentQuote(
  ticker: string,
  options: CnHkProviderOptions = {},
): Promise<CnHkQuoteResult> {
  const source = "tencent:quote";
  const normalized = normalizeSymbol(ticker);
  assertCnHkMarket(normalized, "tencent", source);

  const tencentCode = normalized.providers.tencent;
  if (!tencentCode) {
    throw new DataSourceError({
      source,
      message: `Tencent does not support symbol "${normalized.canonical}".`,
      guidance: "腾讯实时行情仅支持沪深 A 股与港股标的（北交所请使用东方财富数据源）。",
    });
  }

  const now = options.now ?? (() => new Date());
  const url = `https://qt.gtimg.cn/q=${encodeURIComponent(tencentCode)}`;
  const body = await safeFetchText(url, buildSafeFetchOptions(source, options, "gb18030"));

  const payloadMatch = /="([^"]*)"/.exec(body);
  const payload = payloadMatch?.[1]?.trim() ?? "";
  if (payload.length === 0) {
    throw new DataSourceError({
      source,
      message: `Tencent returned empty quote payload for "${normalized.canonical}" (${tencentCode}).`,
      guidance: `腾讯行情未返回 ${normalized.canonical} 的有效报价，请确认代码是否正确。`,
    });
  }

  const fields = payload.split("~");
  const returnedCode = fields[2]?.trim() ?? "";
  if (returnedCode.length > 0 && !codesMatch(returnedCode, normalized)) {
    throw new DataSourceError({
      source,
      message: `Tencent quote code mismatch: expected "${normalized.baseCode}", got "${returnedCode}".`,
      guidance: "腾讯行情返回的标的代码与请求不一致，已拦截异常响应。",
    });
  }

  const price = toFinitePositive(fields[3]);
  if (price === null) {
    throw new DataSourceError({
      source,
      message: `Tencent returned invalid price for "${normalized.canonical}".`,
      guidance: `腾讯行情未返回 ${normalized.canonical} 的有效最新价格。`,
    });
  }

  const prevClose = toFinitePositive(fields[4]);
  let changePercent = toFiniteNumber(fields[32]);
  if (changePercent === null && prevClose !== null) {
    changePercent = ((price - prevClose) / prevClose) * 100;
  }

  const marketCapYi = toFinitePositive(fields[45]);
  const marketCap = marketCapYi !== null ? marketCapYi * 1e8 : null;
  const trailingPE = toFinitePositive(fields[39]);
  const shortName = fields[1]?.trim() || null;
  const parsedTime = parseTencentTimestamp(fields[30]);

  return {
    provider: "tencent",
    ticker: normalized.canonical,
    upstreamSymbol: tencentCode,
    shortName,
    longName: shortName,
    price,
    currency: normalized.currency,
    changePercent,
    marketCap,
    ...(trailingPE !== null ? { trailingPE } : {}),
    marketTimeKnown: parsedTime !== undefined,
    marketSymbolKnown: codesMatch(returnedCode, normalized),
    asOf: parsedTime ?? now().toISOString(),
    sourceUrl: expectedMarketUrl("tencent", normalized, "quote"),
  };
}

interface TencentKlineResponse {
  code?: unknown;
  msg?: unknown;
  data?: Record<string, { day?: unknown; hfqday?: unknown }> | undefined;
}

function extractTencentRows(
  json: TencentKlineResponse,
  tencentCode: string,
  preferHfq: boolean,
  source: string,
): unknown[][] {
  if (typeof json.code !== "number" || json.code !== 0) {
    throw new DataSourceError({
      source,
      message: `Tencent kline API returned error code ${String(json.code)} (${String(json.msg ?? "unknown")}).`,
      guidance: "腾讯历史行情接口返回异常状态码，请稍后重试或切换其他数据源。",
    });
  }

  const symbolNode = json.data?.[tencentCode];
  if (!symbolNode || typeof symbolNode !== "object") {
    return [];
  }

  const rawList = preferHfq ? (symbolNode.hfqday ?? symbolNode.day) : symbolNode.day;
  if (!Array.isArray(rawList)) {
    return [];
  }
  return rawList.filter((item): item is unknown[] => Array.isArray(item));
}

async function fetchTencentUnadjustedBars(params: {
  tencentCode: string;
  market: "a_share" | "hk_equity";
  startDate: string;
  endDate: string;
  options: CnHkProviderOptions;
}): Promise<Map<string, RawBar>> {
  const { tencentCode, market, startDate, endDate, options } = params;
  const source = "tencent:price_history";
  const bars = new Map<string, RawBar>();
  const seenEnds = new Set<string>();
  let cursorEnd = endDate;

  for (let page = 0; page < MAX_TENCENT_PAGES; page++) {
    if (seenEnds.has(cursorEnd) || cursorEnd < startDate) {
      break;
    }
    seenEnds.add(cursorEnd);

    const param = `${tencentCode},day,${startDate},${cursorEnd},${TENCENT_PAGE_SIZE}`;
    const url = `https://web.ifzq.gtimg.cn/appstock/app/kline/kline?param=${encodeURIComponent(param)}`;
    const json = await safeFetchJson<TencentKlineResponse>(
      url,
      buildSafeFetchOptions(source, options),
    );
    const rows = extractTencentRows(json, tencentCode, false, source);
    if (rows.length === 0) {
      break;
    }

    let earliestInPage: string | null = null;
    for (const row of rows) {
      const date = normalizeIsoDate(row[0]);
      if (!date) continue;
      if (earliestInPage === null || date < earliestInPage) {
        earliestInPage = date;
      }
      if (date < startDate || date > endDate) {
        continue;
      }
      const close = toFinitePositive(row[2]);
      if (close === null) {
        continue;
      }
      bars.set(date, {
        open: toFinitePositive(row[1]),
        close,
        high: toFinitePositive(row[3]),
        low: toFinitePositive(row[4]),
        volume: normalizeVolumeToShares(toFiniteNumber(row[5]), market),
      });
    }

    if (rows.length < TENCENT_PAGE_SIZE || earliestInPage === null || earliestInPage <= startDate) {
      break;
    }
    cursorEnd = addCalendarDays(earliestInPage, -1);
  }

  return bars;
}

async function fetchTencentHfqCloses(params: {
  tencentCode: string;
  startDate: string;
  endDate: string;
  options: CnHkProviderOptions;
}): Promise<Map<string, number>> {
  const { tencentCode, startDate, endDate, options } = params;
  const source = "tencent:price_history";
  const hfqCloses = new Map<string, number>();
  const seenEnds = new Set<string>();
  let cursorEnd = endDate;

  try {
    for (let page = 0; page < MAX_TENCENT_PAGES; page++) {
      if (seenEnds.has(cursorEnd) || cursorEnd < startDate) {
        break;
      }
      seenEnds.add(cursorEnd);

      const param = `${tencentCode},day,${startDate},${cursorEnd},${TENCENT_PAGE_SIZE},hfq`;
      const url = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${encodeURIComponent(param)}`;
      const json = await safeFetchJson<TencentKlineResponse>(
        url,
        buildSafeFetchOptions(source, options),
      );
      const rows = extractTencentRows(json, tencentCode, true, source);
      if (rows.length === 0) {
        break;
      }

      let earliestInPage: string | null = null;
      for (const row of rows) {
        const date = normalizeIsoDate(row[0]);
        if (!date) continue;
        if (earliestInPage === null || date < earliestInPage) {
          earliestInPage = date;
        }
        if (date < startDate || date > endDate) {
          continue;
        }
        const hfqClose = toFinitePositive(row[2]);
        if (hfqClose !== null) {
          hfqCloses.set(date, hfqClose);
        }
      }

      if (
        rows.length < TENCENT_PAGE_SIZE ||
        earliestInPage === null ||
        earliestInPage <= startDate
      ) {
        break;
      }
      cursorEnd = addCalendarDays(earliestInPage, -1);
    }
  } catch (error) {
    if (options.signal?.aborted) {
      throw error;
    }
    // Back-adjusted series is best-effort: missing dates are explicitly marked null in adjusted.closes.
  }

  return hfqCloses;
}

export async function fetchTencentPriceHistory(
  ticker: string,
  options: CnHkPriceHistoryOptions = {},
): Promise<CnHkPriceHistoryResult> {
  const source = "tencent:price_history";
  const normalized = normalizeSymbol(ticker);
  const market = assertCnHkMarket(normalized, "tencent", source);

  const tencentCode = normalized.providers.tencent;
  if (!tencentCode) {
    throw new DataSourceError({
      source,
      message: `Tencent does not support symbol "${normalized.canonical}".`,
      guidance: "腾讯历史行情仅支持沪深 A 股与港股标的（北交所请使用东方财富数据源）。",
    });
  }

  const range: YahooPriceRange = options.range ?? "1y";
  const interval: YahooPriceInterval = options.interval ?? "1d";
  if (interval !== "1d") {
    throw new DataSourceError({
      source,
      message: `Tencent price history only supports daily ("1d") interval, got "${interval}".`,
      guidance: "腾讯历史行情仅支持日线（1d），周线/月线请使用东方财富或 Yahoo Finance。",
    });
  }

  const now = (options.now ?? (() => new Date()))();
  const cutoff = resolveExchangeCutoffState(market, now);
  const parquetStore = new ParquetPriceStore({
    provider: "tencent",
    cacheDir: options.parquetCacheDir,
    freshnessMs: options.parquetFreshnessMs,
  });

  const cached = await tryReadParquetCache({
    parquetStore,
    provider: "tencent",
    normalized,
    upstreamSymbol: tencentCode,
    range,
    interval,
    now,
    fallbackCutoff: cutoff,
  });
  if (cached) {
    return cached;
  }

  const startDate = computeRangeStartDate(range, now);
  const endDate = cutoff.todayExchangeDate;

  const rawBars = await fetchTencentUnadjustedBars({
    tencentCode,
    market,
    startDate,
    endDate,
    options,
  });

  if (rawBars.size === 0) {
    throw new DataSourceError({
      source,
      message: `Tencent returned no valid daily bars for "${normalized.canonical}" (${range}).`,
      guidance: `腾讯未返回 ${normalized.canonical} 在 ${range} 区间内的有效日线数据。`,
    });
  }

  const hfqCloses = await fetchTencentHfqCloses({
    tencentCode,
    startDate,
    endDate,
    options,
  });

  const byDate = new Map<string, PricePoint>();
  for (const [date, bar] of rawBars) {
    byDate.set(date, {
      ...bar,
      adjclose: hfqCloses.get(date) ?? null,
    });
  }

  const sortedDates = [...byDate.keys()].sort();
  const asOf = now.toISOString();

  const result = buildCnHkPriceHistoryResult({
    provider: "tencent",
    normalized,
    upstreamSymbol: tencentCode,
    range,
    interval,
    cutoffDate: cutoff.todayExchangeDate,
    cutoffClosed: cutoff.cutoffClosed,
    asOf,
    marketTimeKnown: true,
    marketSymbolKnown: true,
    byDate,
    sortedDates,
  });

  await tryWriteParquetCache({
    parquetStore,
    provider: "tencent",
    normalized,
    range,
    now,
    cutoffDate: cutoff.todayExchangeDate,
    cutoffClosed: cutoff.cutoffClosed,
    asOf,
    byDate,
    sortedDates,
  });

  return result;
}

// ============================================================================
// Eastmoney Quote, History & Symbol Search
// ============================================================================

interface EastmoneyQuoteResponse {
  rc?: unknown;
  data?: {
    f43?: unknown;
    f57?: unknown;
    f58?: unknown;
    f59?: unknown;
    f60?: unknown;
    f116?: unknown;
    f124?: unknown;
    f162?: unknown;
    f169?: unknown;
    f170?: unknown;
  } | null;
}

export async function fetchEastmoneyQuote(
  ticker: string,
  options: CnHkProviderOptions = {},
): Promise<CnHkQuoteResult> {
  const source = "eastmoney:quote";
  const normalized = normalizeSymbol(ticker);
  assertCnHkMarket(normalized, "eastmoney", source);
  const secid = normalized.providers.eastmoneySecid as string;

  const now = options.now ?? (() => new Date());
  const url = `https://push2.eastmoney.com/api/qt/stock/get?secid=${encodeURIComponent(secid)}&fields=f43,f57,f58,f59,f60,f169,f170,f116,f162,f124`;
  const json = await safeFetchJson<EastmoneyQuoteResponse>(
    url,
    buildSafeFetchOptions(source, options),
  );

  if (json.rc !== 0 || !json.data || typeof json.data !== "object") {
    throw new DataSourceError({
      source,
      message: `Eastmoney quote API returned invalid response (rc=${String(json.rc)}) for "${normalized.canonical}".`,
      guidance: `东方财富未返回 ${normalized.canonical} 的有效报价，请稍后重试。`,
    });
  }

  const data = json.data;
  const returnedCode = typeof data.f57 === "string" ? data.f57.trim() : "";
  if (returnedCode.length > 0 && !codesMatch(returnedCode, normalized)) {
    throw new DataSourceError({
      source,
      message: `Eastmoney quote code mismatch: expected "${normalized.baseCode}", got "${returnedCode}".`,
      guidance: "东方财富返回的标的代码与请求不一致，已拦截异常响应。",
    });
  }

  const rawDecimals = toFiniteNumber(data.f59);
  const decimals =
    rawDecimals !== null && Number.isInteger(rawDecimals) && rawDecimals >= 0 && rawDecimals <= 6
      ? rawDecimals
      : 2;
  const priceScale = 10 ** decimals;

  const rawPrice = toFiniteNumber(data.f43);
  const price = rawPrice !== null && rawPrice > 0 ? rawPrice / priceScale : null;
  if (price === null) {
    throw new DataSourceError({
      source,
      message: `Eastmoney returned invalid price for "${normalized.canonical}".`,
      guidance: `东方财富未返回 ${normalized.canonical} 的有效最新价格。`,
    });
  }

  const rawPrevClose = toFiniteNumber(data.f60);
  const prevClose = rawPrevClose !== null && rawPrevClose > 0 ? rawPrevClose / priceScale : null;
  const rawChangePct = toFiniteNumber(data.f170);
  let changePercent = rawChangePct !== null ? rawChangePct / 100 : null;
  if (changePercent === null && prevClose !== null) {
    changePercent = ((price - prevClose) / prevClose) * 100;
  }

  const marketCap = toFinitePositive(data.f116);
  const rawPe = toFiniteNumber(data.f162);
  const trailingPE = rawPe !== null && rawPe > 0 ? rawPe / 100 : null;
  const shortName =
    typeof data.f58 === "string" && data.f58.trim().length > 0 ? data.f58.trim() : null;

  const rawUnixSec = toFinitePositive(data.f124);
  const parsedTime =
    rawUnixSec !== null && Number.isFinite(new Date(rawUnixSec * 1000).getTime())
      ? new Date(rawUnixSec * 1000).toISOString()
      : undefined;

  return {
    provider: "eastmoney",
    ticker: normalized.canonical,
    upstreamSymbol: secid,
    shortName,
    longName: shortName,
    price,
    currency: normalized.currency,
    changePercent,
    marketCap,
    ...(trailingPE !== null ? { trailingPE } : {}),
    marketTimeKnown: parsedTime !== undefined,
    marketSymbolKnown: codesMatch(returnedCode, normalized),
    asOf: parsedTime ?? now().toISOString(),
    sourceUrl: expectedMarketUrl("eastmoney", normalized, "quote"),
  };
}

interface EastmoneyKlineResponse {
  rc?: unknown;
  data?: {
    code?: unknown;
    klines?: unknown;
  } | null;
}

function parseEastmoneyKlines(
  json: EastmoneyKlineResponse,
  market: "a_share" | "hk_equity",
  source: string,
): Map<string, RawBar> {
  if (json.rc !== 0 || !json.data || !Array.isArray(json.data.klines)) {
    throw new DataSourceError({
      source,
      message: `Eastmoney kline API returned invalid response (rc=${String(json.rc)}).`,
      guidance: "东方财富历史行情接口返回异常响应，请稍后重试或切换其他数据源。",
    });
  }

  const bars = new Map<string, RawBar>();
  for (const item of json.data.klines) {
    if (typeof item !== "string") continue;
    const parts = item.split(",");
    const date = normalizeIsoDate(parts[0]);
    const close = toFinitePositive(parts[2]);
    if (!date || close === null) continue;
    bars.set(date, {
      open: toFinitePositive(parts[1]),
      close,
      high: toFinitePositive(parts[3]),
      low: toFinitePositive(parts[4]),
      volume: normalizeVolumeToShares(toFiniteNumber(parts[5]), market),
    });
  }
  return bars;
}

export async function fetchEastmoneyPriceHistory(
  ticker: string,
  options: CnHkPriceHistoryOptions = {},
): Promise<CnHkPriceHistoryResult> {
  const source = "eastmoney:price_history";
  const normalized = normalizeSymbol(ticker);
  const market = assertCnHkMarket(normalized, "eastmoney", source);
  const secid = normalized.providers.eastmoneySecid as string;

  const range: YahooPriceRange = options.range ?? "1y";
  const interval: YahooPriceInterval = options.interval ?? "1d";
  const klt = EASTMONEY_KLT_BY_INTERVAL[interval];
  if (klt === undefined) {
    throw new DataSourceError({
      source,
      message: `Eastmoney price history does not support interval "${interval}".`,
      guidance: "东方财富历史行情仅支持日线（1d）、周线（1wk）与月线（1mo）。",
    });
  }

  const now = (options.now ?? (() => new Date()))();
  const cutoff = resolveExchangeCutoffState(market, now);
  const parquetStore =
    interval === "1d"
      ? new ParquetPriceStore({
          provider: "eastmoney",
          cacheDir: options.parquetCacheDir,
          freshnessMs: options.parquetFreshnessMs,
        })
      : undefined;

  const cached = await tryReadParquetCache({
    parquetStore,
    provider: "eastmoney",
    normalized,
    upstreamSymbol: secid,
    range,
    interval,
    now,
    fallbackCutoff: cutoff,
  });
  if (cached) {
    return cached;
  }

  const startDate = computeRangeStartDate(range, now);
  const endDate = cutoff.todayExchangeDate;
  const beg = range === "max" ? "0" : startDate.replace(/-/g, "");
  const end = endDate.replace(/-/g, "");

  const buildUrl = (fqt: 0 | 2) =>
    `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${encodeURIComponent(secid)}&klt=${klt}&fqt=${fqt}&beg=${beg}&end=${end}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57`;

  const unadjustedJson = await safeFetchJson<EastmoneyKlineResponse>(
    buildUrl(0),
    buildSafeFetchOptions(source, options),
  );
  const rawBars = parseEastmoneyKlines(unadjustedJson, market, source);

  const returnedCode =
    typeof unadjustedJson.data?.code === "string" ? unadjustedJson.data.code.trim() : "";
  if (returnedCode.length > 0 && !codesMatch(returnedCode, normalized)) {
    throw new DataSourceError({
      source,
      message: `Eastmoney price history code mismatch: expected "${normalized.baseCode}", got "${returnedCode}".`,
      guidance: "东方财富历史行情返回的标的代码与请求不一致，已拦截异常响应。",
    });
  }
  const marketSymbolKnown = codesMatch(returnedCode, normalized);

  if (rawBars.size === 0) {
    throw new DataSourceError({
      source,
      message: `Eastmoney returned no valid bars for "${normalized.canonical}" (${range}/${interval}).`,
      guidance: `东方财富未返回 ${normalized.canonical} 在 ${range} 区间内的有效历史数据。`,
    });
  }

  const hfqCloses = new Map<string, number>();
  try {
    const hfqJson = await safeFetchJson<EastmoneyKlineResponse>(
      buildUrl(2),
      buildSafeFetchOptions(source, options),
    );
    const hfqBars = parseEastmoneyKlines(hfqJson, market, source);
    for (const [date, bar] of hfqBars) {
      hfqCloses.set(date, bar.close);
    }
  } catch (error) {
    if (options.signal?.aborted) {
      throw error;
    }
    // Back-adjusted series is best-effort: missing dates are explicitly marked null in adjusted.closes.
  }

  const byDate = new Map<string, PricePoint>();
  for (const [date, bar] of rawBars) {
    byDate.set(date, {
      ...bar,
      adjclose: hfqCloses.get(date) ?? null,
    });
  }

  const sortedDates = [...byDate.keys()].sort();
  const asOf = now.toISOString();

  const result = buildCnHkPriceHistoryResult({
    provider: "eastmoney",
    normalized,
    upstreamSymbol: secid,
    range,
    interval,
    cutoffDate: cutoff.todayExchangeDate,
    cutoffClosed: cutoff.cutoffClosed,
    asOf,
    marketTimeKnown: true,
    marketSymbolKnown,
    byDate,
    sortedDates,
  });

  if (marketSymbolKnown) {
    await tryWriteParquetCache({
      parquetStore,
      provider: "eastmoney",
      normalized,
      range,
      now,
      cutoffDate: cutoff.todayExchangeDate,
      cutoffClosed: cutoff.cutoffClosed,
      asOf,
      byDate,
      sortedDates,
    });
  }

  return result;
}

interface EastmoneySuggestItem {
  Code?: unknown;
  Name?: unknown;
  MktNum?: unknown;
  SecurityTypeName?: unknown;
  Classify?: unknown;
}

interface EastmoneySuggestResponse {
  QuotationCodeTable?: {
    Data?: unknown;
  } | null;
}

function mapEastmoneySuggestItem(item: EastmoneySuggestItem): MarketSearchResult | null {
  const code = typeof item.Code === "string" ? item.Code.trim() : "";
  const mktNum = typeof item.MktNum === "string" ? item.MktNum.trim() : "";
  const securityTypeName =
    typeof item.SecurityTypeName === "string" ? item.SecurityTypeName.trim() : "";
  const rawName = typeof item.Name === "string" ? item.Name.trim() : "";

  if (code.length === 0 || mktNum.length === 0) {
    return null;
  }

  let candidateSymbol: string | null = null;
  let exchange: string | undefined;

  if (mktNum === "1" && /^\d{6}$/.test(code)) {
    candidateSymbol = `${code}.SH`;
    exchange = "SSE";
  } else if (mktNum === "0" && /^\d{6}$/.test(code)) {
    const isBse = securityTypeName.includes("京") || /^(?:4|8|92)/.test(code);
    candidateSymbol = isBse ? `${code}.BJ` : `${code}.SZ`;
    exchange = isBse ? "BSE" : "SZSE";
  } else if (mktNum === "116" && /^\d{1,5}$/.test(code)) {
    candidateSymbol = `${code}.HK`;
    exchange = "HKEX";
  } else if (mktNum === "105" || mktNum === "106" || mktNum === "107") {
    candidateSymbol = code.replace(/_/g, "-");
    exchange = mktNum === "105" ? "NASDAQ" : mktNum === "106" ? "NYSE" : "AMEX";
  } else {
    return null;
  }

  let normalized: NormalizedSymbol;
  try {
    normalized = normalizeSymbol(candidateSymbol);
  } catch {
    return null;
  }

  const basePayload = {
    symbol: normalized.canonical,
    ...(exchange !== undefined ? { exchange } : {}),
    provider: "eastmoney" as const,
  };

  if (rawName.length > 0) {
    const withName = marketSearchResultSchema.safeParse({
      ...basePayload,
      name: rawName,
    });
    if (withName.success) {
      return withName.data;
    }
  }

  const withoutName = marketSearchResultSchema.safeParse(basePayload);
  return withoutName.success ? withoutName.data : null;
}

export async function searchEastmoneySymbols(
  query: string,
  options: EastmoneySearchOptions = {},
): Promise<MarketSearchResult[]> {
  const trimmed = query.trim();
  if (trimmed.length === 0) {
    return [];
  }

  const count = Math.max(1, Math.min(12, Math.floor(options.count ?? 12)));
  const source = "eastmoney:find_instrument";
  const url = `https://searchapi.eastmoney.com/api/suggest/get?input=${encodeURIComponent(trimmed)}&type=14&count=${count}`;
  const json = await safeFetchJson<EastmoneySuggestResponse>(
    url,
    buildSafeFetchOptions(source, options),
  );

  const rawItems = json.QuotationCodeTable?.Data;
  if (!Array.isArray(rawItems)) {
    return [];
  }

  const results: MarketSearchResult[] = [];
  const seen = new Set<string>();

  for (const rawItem of rawItems) {
    if (!rawItem || typeof rawItem !== "object") {
      continue;
    }
    const mapped = mapEastmoneySuggestItem(rawItem as EastmoneySuggestItem);
    if (!mapped || seen.has(mapped.symbol)) {
      continue;
    }
    seen.add(mapped.symbol);
    results.push(mapped);
    if (results.length >= count) {
      break;
    }
  }

  return results;
}

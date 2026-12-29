import YahooFinance from "yahoo-finance2";
import { ExtendedCookieJar } from "yahoo-finance2/lib/cookieJar";
import { DataSourceError } from "./data-source-error.js";
import { type ParquetPriceRow, ParquetPriceStore } from "./parquet-price-store.js";
import type { MarketProviderId } from "./symbol-normalizer.js";

export { DataSourceError };

export type YahooPriceRange =
  | "5d"
  | "1mo"
  | "3mo"
  | "6mo"
  | "1y"
  | "2y"
  | "5y"
  | "10y"
  | "ytd"
  | "max";

export type YahooPriceInterval = "1d" | "5d" | "1wk" | "1mo" | "3mo";

export interface YahooRawQuote {
  symbol?: string | undefined;
  shortName?: string | undefined;
  longName?: string | undefined;
  regularMarketPrice?: number | undefined;
  currency?: string | undefined;
  regularMarketChangePercent?: number | undefined;
  marketCap?: number | undefined;
  trailingPE?: number | undefined;
  fiftyTwoWeekLow?: number | undefined;
  fiftyTwoWeekHigh?: number | undefined;
  regularMarketTime?: Date | string | number | undefined;
}

export interface YahooRawChartQuote {
  date: Date | string | number;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  volume: number | null;
  adjclose?: number | null | undefined;
}

export interface YahooRawChartMeta {
  currency?: string | undefined;
  symbol?: string | undefined;
  regularMarketTime?: Date | string | number | undefined;
  exchangeTimezoneName?: string;
  instrumentType?: string;
  dataGranularity?: string;
  currentTradingPeriod?: {
    regular?: { start?: Date | string | number; end?: Date | string | number };
  };
}

export interface YahooRawChartResult {
  meta?: YahooRawChartMeta | undefined;
  quotes: YahooRawChartQuote[];
  events?: { dividends?: unknown; splits?: unknown } | undefined;
}

interface YahooRequestOptions {
  validateResult?: boolean;
  fetch?: typeof fetch;
  fetchOptions: { signal: AbortSignal };
}

export interface YahooFinanceClient {
  quote(
    symbol: string,
    options?: Record<string, never>,
    requestOptions?: YahooRequestOptions,
  ): Promise<YahooRawQuote>;
  search?(
    query: string,
    options: { quotesCount: number; newsCount: number },
    requestOptions: YahooRequestOptions,
  ): Promise<{ quotes: unknown[]; news?: unknown }>;
  chart(
    symbol: string,
    options: {
      period1: Date | string | number;
      period2?: Date | string | number;
      interval?: YahooPriceInterval;
      events?: string;
    },
    requestOptions?: YahooRequestOptions,
  ): Promise<YahooRawChartResult>;
}

export interface YahooProviderOptions {
  client?: YahooFinanceClient | undefined;
  now?: (() => Date) | undefined;
  signal?: AbortSignal | undefined;
}

export interface YahooPriceHistoryOptions extends YahooProviderOptions {
  range?: YahooPriceRange | undefined;
  interval?: YahooPriceInterval | undefined;
  parquetCacheDir?: string | null | undefined;
  parquetFreshnessMs?: number | undefined;
}

export interface YahooQuoteResult {
  provider?: MarketProviderId | undefined;
  ticker: string;
  upstreamSymbol?: string | undefined;
  shortName: string | null;
  longName: string | null;
  price: number;
  currency: string | null;
  changePercent: number | null;
  marketCap: number | null;
  trailingPE?: number;
  fiftyTwoWeekLow?: number;
  fiftyTwoWeekHigh?: number;
  marketTimeKnown: boolean;
  marketSymbolKnown: boolean;
  asOf: string;
  sourceUrl: string;
}

export interface YahooPriceHistoryResult {
  provider?: MarketProviderId | undefined;
  ticker: string;
  upstreamSymbol?: string | undefined;
  range: YahooPriceRange;
  interval: YahooPriceInterval;
  currency: string | null;
  dates: string[];
  closes: number[];
  opens: (number | null)[];
  highs: (number | null)[];
  lows: (number | null)[];
  volumes: (number | null)[];
  perYear: number;
  priceBasis?: "provider_close" | "unadjusted" | undefined;
  volumeUnit?: "shares" | undefined;
  exchangeTimezone?: string | null;
  marketDate?: string | null;
  instrumentType?: string | null;
  status?: BarStatus[];
  adjusted?: YahooAdjustedHistory | undefined;
  marketTimeKnown: boolean;
  marketSymbolKnown: boolean;
  asOf: string;
  sourceUrl: string;
}

export type BarStatus = "final" | "provisional" | "incomplete" | "unknown";

export interface YahooAdjustedHistory {
  ticker: string;
  currency: string | null;
  interval: YahooPriceInterval;
  perYear: number;
  priceBasis: "split_dividend_adjusted";
  exchangeTimezone: string | null;
  marketDate: string | null;
  instrumentType: string | null;
  dates: string[];
  closes: (number | null)[];
  opens: (number | null)[];
  highs: (number | null)[];
  lows: (number | null)[];
  status: BarStatus[];
  coverage: {
    complete: null;
    missingAdjustedDates: string[];
    excludedDates: string[];
    missingObservationDates: string[];
    possibleGapDates: string[];
  };
}

export function exchangeDateFormatter(zone: string | undefined): Intl.DateTimeFormat | undefined {
  if (!zone) return undefined;
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    return undefined;
  }
}

export function observationsPerYear(interval: YahooPriceInterval, crypto: boolean): number {
  switch (interval) {
    case "1d":
      return crypto ? 365 : 252;
    case "5d":
      return crypto ? 73 : 252 / 5;
    case "1wk":
      return 52;
    case "1mo":
      return 12;
    case "3mo":
      return 4;
  }
}

function barStatus(
  date: string,
  latest: string,
  cutoffDate: string | undefined,
  cutoffClosed: boolean,
  sessionKnown: boolean,
  interval: YahooPriceInterval,
): BarStatus {
  if (!cutoffDate || date > cutoffDate) return "unknown";
  if (date < latest && latest <= cutoffDate) return "final";
  if (interval !== "1d") return "unknown";
  if (date < cutoffDate || cutoffClosed) return "provisional";
  return sessionKnown ? "incomplete" : "unknown";
}

let defaultClient: YahooFinanceClient | undefined;

export function createYahooClient(): YahooFinanceClient {
  // The library's default jar is shared across instances. Crumb acquisition is
  // keyed by jar, so each independently cancellable request needs its own jar.
  return new YahooFinance({ cookieJar: new ExtendedCookieJar() }) as unknown as YahooFinanceClient;
}

function getDefaultClient(): YahooFinanceClient {
  if (!defaultClient) {
    defaultClient = createYahooClient();
  }
  return defaultClient;
}

function normalizeTicker(ticker: string): string {
  const normalized = ticker.trim().toUpperCase();
  if (normalized.length === 0) {
    throw new DataSourceError({
      source: "yahoo",
      message: "股票代码不能为空。",
      guidance: "请输入有效的标的代码（例如 AAPL、MSFT、0700.HK）。",
    });
  }
  return normalized;
}

function toFiniteNumberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function toIsoTimestamp(value: Date | string | number | undefined): string | undefined {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value.toISOString();
  }
  if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) {
      return parsed.toISOString();
    }
  }
  return undefined;
}

function toIsoDate(value: Date | string | number): string | null {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return null;
  }
  return date.toISOString().slice(0, 10);
}

function computePeriodStart(range: YahooPriceRange, end: Date): Date {
  const year = end.getUTCFullYear();
  const month = end.getUTCMonth();
  const day = end.getUTCDate();

  switch (range) {
    case "5d":
      return new Date(Date.UTC(year, month, day - 5));
    case "1mo":
      return new Date(Date.UTC(year, month - 1, day));
    case "3mo":
      return new Date(Date.UTC(year, month - 3, day));
    case "6mo":
      return new Date(Date.UTC(year, month - 6, day));
    case "1y":
      return new Date(Date.UTC(year - 1, month, day));
    case "2y":
      return new Date(Date.UTC(year - 2, month, day));
    case "5y":
      return new Date(Date.UTC(year - 5, month, day));
    case "10y":
      return new Date(Date.UTC(year - 10, month, day));
    case "ytd":
      return new Date(Date.UTC(year, 0, 1));
    case "max":
      return new Date(Date.UTC(1970, 0, 1));
  }
}

export function extractStatusCode(error: unknown): number | undefined {
  if (error && typeof error === "object") {
    const record = error as { status?: unknown; statusCode?: unknown; code?: unknown };
    if (typeof record.status === "number" && Number.isInteger(record.status)) {
      return record.status;
    }
    if (typeof record.statusCode === "number" && Number.isInteger(record.statusCode)) {
      return record.statusCode;
    }
  }
  const message = error instanceof Error ? error.message : String(error);
  const match = /\b(429|404|403|500|502|503|504)\b/.exec(message);
  return match ? Number(match[1]) : undefined;
}

function wrapYahooError(error: unknown, ticker: string, operation: string): DataSourceError {
  if (error instanceof DataSourceError) {
    return error;
  }

  const status = extractStatusCode(error);
  const detail = error instanceof Error ? error.message : String(error);

  let guidance = `Yahoo Finance 获取 ${ticker} ${operation}失败，请稍后重试或检查网络连接。`;
  if (status === 429) {
    guidance = `Yahoo Finance 触发限流（HTTP 429），请稍后重试获取 ${ticker}。`;
  } else if (status === 404) {
    guidance = `Yahoo Finance 未找到标的 ${ticker}（HTTP 404），请确认代码拼写是否正确。`;
  } else if (status !== undefined && status >= 500) {
    guidance = `Yahoo Finance 服务暂时不可用（HTTP ${status}），请稍后重试。`;
  }

  return new DataSourceError({
    source: "yahoo",
    status,
    message: `Yahoo Finance ${operation}失败 (${ticker}): ${detail}`,
    guidance,
    cause: error,
  });
}

export async function fetchYahooQuote(
  ticker: string,
  options: YahooProviderOptions = {},
): Promise<YahooQuoteResult> {
  const normalizedTicker = normalizeTicker(ticker);
  const client = options.client ?? (options.signal ? createYahooClient() : getDefaultClient());
  const now = options.now ?? (() => new Date());

  let raw: YahooRawQuote;
  try {
    raw = options.signal
      ? await client.quote(normalizedTicker, {}, { fetchOptions: { signal: options.signal } })
      : await client.quote(normalizedTicker);
  } catch (error) {
    throw wrapYahooError(error, normalizedTicker, "实时报价");
  }

  const price = toFiniteNumberOrNull(raw?.regularMarketPrice);
  if (price === null) {
    throw new DataSourceError({
      source: "yahoo",
      message: `Yahoo Finance 未返回 ${normalizedTicker} 的有效最新价格。`,
      guidance: `请确认标的代码 ${normalizedTicker} 是否存在或当前是否已退市。`,
    });
  }

  const marketTime = toIsoTimestamp(raw.regularMarketTime);
  return {
    ticker: raw.symbol?.trim().toUpperCase() || normalizedTicker,
    marketSymbolKnown: Boolean(raw.symbol?.trim()),
    shortName: typeof raw.shortName === "string" && raw.shortName.length > 0 ? raw.shortName : null,
    longName: typeof raw.longName === "string" && raw.longName.length > 0 ? raw.longName : null,
    price,
    currency: typeof raw.currency === "string" && raw.currency.length > 0 ? raw.currency : null,
    changePercent: toFiniteNumberOrNull(raw.regularMarketChangePercent),
    marketCap: toFiniteNumberOrNull(raw.marketCap),
    asOf: marketTime ?? now().toISOString(),
    marketTimeKnown: marketTime !== undefined,
    ...(toFiniteNumberOrNull(raw.trailingPE) !== null
      ? { trailingPE: raw.trailingPE as number }
      : {}),
    ...(toFiniteNumberOrNull(raw.fiftyTwoWeekLow) !== null
      ? { fiftyTwoWeekLow: raw.fiftyTwoWeekLow as number }
      : {}),
    ...(toFiniteNumberOrNull(raw.fiftyTwoWeekHigh) !== null
      ? { fiftyTwoWeekHigh: raw.fiftyTwoWeekHigh as number }
      : {}),
    sourceUrl: `https://finance.yahoo.com/quote/${encodeURIComponent(normalizedTicker)}`,
  };
}

/** Search with a request-scoped auth jar, independent of formal research and other reads. */
export async function searchYahooSymbols(
  query: string,
  signal: AbortSignal,
  client = createYahooClient(),
  allowPartial = false,
): Promise<unknown[]> {
  try {
    if (!client.search) throw new Error("Search unavailable");
    const result = await client.search(
      query,
      { quotesCount: 12, newsCount: 0 },
      {
        fetchOptions: { signal },
        ...(allowPartial ? { validateResult: false } : {}),
      },
    );
    return result.quotes;
  } catch (error) {
    throw wrapYahooError(error, query, "标的检索");
  }
}

interface PricePoint {
  close: number;
  open: number | null;
  high: number | null;
  low: number | null;
  volume: number | null;
  adjclose: number | null;
}

function buildYahooPriceHistoryResult(params: {
  normalizedTicker: string;
  resolvedTicker: string;
  marketSymbolKnown: boolean;
  marketTimeKnown: boolean;
  range: YahooPriceRange;
  interval: YahooPriceInterval;
  currency: string | null;
  exchangeTimezone: string | null;
  instrumentType: string | null;
  marketDate: string | null;
  cutoffDate: string | undefined;
  cutoffClosed: boolean;
  sessionKnown: boolean;
  asOf: string;
  byDate: Map<string, PricePoint>;
  sortedDates: string[];
  missingObservationDates: Set<string>;
}): YahooPriceHistoryResult {
  const {
    normalizedTicker,
    resolvedTicker,
    marketSymbolKnown,
    marketTimeKnown,
    range,
    interval,
    currency,
    exchangeTimezone,
    instrumentType,
    marketDate,
    cutoffDate,
    cutoffClosed,
    sessionKnown,
    asOf,
    byDate,
    sortedDates,
    missingObservationDates,
  } = params;
  const perYear = observationsPerYear(interval, instrumentType === "CRYPTOCURRENCY");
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
    ticker: resolvedTicker,
    currency,
    interval,
    perYear,
    exchangeTimezone,
    marketDate,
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
  // Retain missing observed sessions as nulls so research cannot silently bridge them.
  const observedDates = [...new Set([...sortedDates, ...missingObservationDates])].sort();
  const latest =
    sortedDates
      .filter(
        (date) =>
          cutoffDate &&
          (date < cutoffDate || (date === cutoffDate && (interval !== "1d" || cutoffClosed))),
      )
      .at(-1) ?? "";
  const statusByDate = new Map<string, BarStatus>();
  for (const date of observedDates) {
    const point = byDate.get(date);
    const status = barStatus(date, latest, cutoffDate, cutoffClosed, sessionKnown, interval);
    statusByDate.set(date, status);
    if (status === "incomplete" || status === "unknown") {
      adjusted.coverage.excludedDates.push(date);
      continue;
    }
    const adjclose = point?.adjclose;
    const factor = point && adjclose != null && adjclose > 0 ? adjclose / point.close : null;
    const valid = factor !== null && Number.isFinite(factor) && factor > 0;
    const scale = (value: number | null | undefined) =>
      valid && value != null && value > 0 && Number.isFinite(value * factor)
        ? value * factor
        : null;
    adjusted.dates.push(date);
    adjusted.closes.push(valid ? (adjclose ?? null) : null);
    adjusted.opens.push(scale(point?.open));
    adjusted.highs.push(scale(point?.high));
    adjusted.lows.push(scale(point?.low));
    adjusted.status.push(status);
    if (!point) adjusted.coverage.missingObservationDates.push(date);
    else if (!valid) adjusted.coverage.missingAdjustedDates.push(date);
  }
  // A missing weekday could be a holiday, suspension or missing vendor data. Report
  // possible gaps without manufacturing an exchange calendar. Crypto trades daily.
  if (interval === "1d" && adjusted.dates.length > 1) {
    const seen = new Set(adjusted.dates);
    const first = adjusted.dates[0] as string;
    const last = adjusted.dates.at(-1) as string;
    for (
      let day = new Date(first);
      day.toISOString().slice(0, 10) < last;
      day.setUTCDate(day.getUTCDate() + 1)
    ) {
      const date = day.toISOString().slice(0, 10);
      if (
        !seen.has(date) &&
        (instrumentType === "CRYPTOCURRENCY" || (day.getUTCDay() !== 0 && day.getUTCDay() !== 6))
      )
        adjusted.coverage.possibleGapDates.push(date);
    }
  }
  return {
    ticker: resolvedTicker,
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
    marketDate: adjusted.marketDate,
    instrumentType,
    status: dates.map((date) => statusByDate.get(date) ?? "unknown"),
    adjusted,
    asOf,
    marketTimeKnown,
    sourceUrl: `https://finance.yahoo.com/quote/${encodeURIComponent(normalizedTicker)}/history`,
  };
}

export async function fetchYahooPriceHistory(
  ticker: string,
  options: YahooPriceHistoryOptions = {},
): Promise<YahooPriceHistoryResult> {
  const normalizedTicker = normalizeTicker(ticker);
  const range: YahooPriceRange = options.range ?? "1y";
  const interval: YahooPriceInterval = options.interval ?? "1d";
  const now = options.now ?? (() => new Date());
  const period2 = now();
  const period1 = computePeriodStart(range, period2);

  const parquetStore =
    interval === "1d" && (options.parquetCacheDir !== undefined || options.client === undefined)
      ? new ParquetPriceStore({
          cacheDir: options.parquetCacheDir,
          freshnessMs: options.parquetFreshnessMs,
        })
      : undefined;

  if (parquetStore?.isEnabled()) {
    try {
      const cached = await parquetStore.readPriceHistory(normalizedTicker, range, period2);
      if (cached) {
        const byDate = new Map<string, PricePoint>();
        for (const row of cached.rows) {
          byDate.set(row.date, {
            close: row.close,
            open: row.open,
            high: row.high,
            low: row.low,
            volume: row.volume,
            adjclose: row.adj_close,
          });
        }
        const sortedDates = [...byDate.keys()].sort();
        const latestCachedDate = sortedDates.at(-1);
        const resolvedTicker = cached.metadata.ticker?.trim().toUpperCase() || normalizedTicker;
        const instrumentType = cached.metadata.instrumentType?.toUpperCase() ?? null;
        return buildYahooPriceHistoryResult({
          normalizedTicker,
          resolvedTicker,
          marketSymbolKnown: cached.metadata.marketSymbolKnown ?? false,
          marketTimeKnown: cached.metadata.marketTimeKnown ?? false,
          range,
          interval,
          currency: cached.metadata.currency ?? null,
          exchangeTimezone: cached.metadata.exchangeTimezone ?? null,
          instrumentType,
          marketDate: cached.metadata.marketDate ?? null,
          cutoffDate:
            cached.metadata.cutoffDate === undefined
              ? latestCachedDate
              : (cached.metadata.cutoffDate ?? undefined),
          cutoffClosed: cached.metadata.cutoffClosed ?? true,
          sessionKnown: cached.metadata.sessionKnown ?? true,
          asOf: cached.metadata.asOf ?? new Date(cached.updatedAtMs).toISOString(),
          byDate,
          sortedDates,
          missingObservationDates: new Set<string>(),
        });
      }
    } catch {
      // Silently fall back to Yahoo network fetch if local parquet cache read fails.
    }
  }

  const client = options.client ?? (options.signal ? createYahooClient() : getDefaultClient());

  let raw: YahooRawChartResult;
  try {
    const query = {
      period1,
      period2,
      interval,
    };
    raw = options.signal
      ? await client.chart(normalizedTicker, query, { fetchOptions: { signal: options.signal } })
      : await client.chart(normalizedTicker, query);
  } catch (error) {
    throw wrapYahooError(error, normalizedTicker, "历史行情");
  }

  if (raw.meta?.dataGranularity && raw.meta.dataGranularity !== interval) {
    throw wrapYahooError(
      new Error("Yahoo returned a different interval"),
      normalizedTicker,
      "历史行情",
    );
  }
  const formatter = exchangeDateFormatter(raw.meta?.exchangeTimezoneName);
  const exchangeTimezone = formatter ? (raw.meta?.exchangeTimezoneName ?? null) : null;
  const instrumentType = raw.meta?.instrumentType?.toUpperCase() ?? null;
  const marketTime = toIsoTimestamp(raw.meta?.regularMarketTime);
  const marketDate = marketTime && formatter ? formatter.format(new Date(marketTime)) : null;
  const cutoffDate =
    marketTime && new Date(marketTime) <= period2 ? (marketDate ?? undefined) : undefined;
  const regular = raw.meta?.currentTradingPeriod?.regular;
  const sessionStart = toIsoTimestamp(regular?.start);
  const sessionEnd = toIsoTimestamp(regular?.end);
  const sessionKnown = Boolean(
    sessionStart &&
      sessionEnd &&
      cutoffDate &&
      formatter?.format(new Date(sessionStart)) === cutoffDate &&
      sessionStart < sessionEnd,
  );
  // A stale observation stays incomplete across request dates. Only a session
  // matching the vendor cutoff date can establish that its closing bar exists.
  const cutoffClosed = Boolean(
    sessionKnown &&
      sessionEnd &&
      marketTime &&
      new Date(sessionEnd) <= period2 &&
      marketTime >= sessionEnd &&
      new Date(marketTime) <= period2,
  );
  const missingObservationDates = new Set<string>();
  const byDate = new Map<string, PricePoint>();

  for (const row of raw?.quotes ?? []) {
    const utcDate = toIsoDate(row.date);
    const date = utcDate && formatter ? formatter.format(new Date(row.date)) : utcDate;
    const close = toFiniteNumberOrNull(row.close);
    if (!date) continue;
    if (close === null || close <= 0) {
      missingObservationDates.add(date);
      continue;
    }
    byDate.set(date, {
      close,
      open: toFiniteNumberOrNull(row.open),
      high: toFiniteNumberOrNull(row.high),
      low: toFiniteNumberOrNull(row.low),
      volume: toFiniteNumberOrNull(row.volume),
      adjclose: toFiniteNumberOrNull(row.adjclose),
    });
  }

  const sortedDates = [...byDate.keys()].sort();
  if (sortedDates.length === 0) {
    throw new DataSourceError({
      source: "yahoo",
      message: `Yahoo Finance 未返回 ${normalizedTicker} 的有效历史价格序列。`,
      guidance: `请检查标的 ${normalizedTicker} 或尝试调整查询时间区间（当前 range=${range}）。`,
    });
  }

  const resolvedTicker = raw.meta?.symbol?.trim().toUpperCase() || normalizedTicker;
  const currency =
    typeof raw.meta?.currency === "string" && raw.meta.currency.length > 0
      ? raw.meta.currency
      : null;
  const marketSymbolKnown = raw.meta?.symbol?.trim().toUpperCase() === normalizedTicker;
  const marketTimeKnown = marketTime !== undefined;
  const asOf = marketTime ?? period2.toISOString();

  const result = buildYahooPriceHistoryResult({
    normalizedTicker,
    resolvedTicker,
    marketSymbolKnown,
    marketTimeKnown,
    range,
    interval,
    currency,
    exchangeTimezone,
    instrumentType,
    marketDate,
    cutoffDate,
    cutoffClosed,
    sessionKnown,
    asOf,
    byDate,
    sortedDates,
    missingObservationDates,
  });

  if (parquetStore?.isEnabled()) {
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
      await parquetStore.upsertPriceHistory(normalizedTicker, parquetRows, {
        updatedAt: period2,
        metadata: {
          ticker: resolvedTicker,
          currency,
          exchangeTimezone,
          instrumentType,
          marketTimeKnown,
          marketSymbolKnown,
          asOf,
          marketDate,
          cutoffDate: cutoffDate ?? null,
          cutoffClosed,
          sessionKnown,
          maxCovered: range === "max",
        },
      });
    } catch {
      // Cache write failure must not fail primary market data response.
    }
  }

  return result;
}

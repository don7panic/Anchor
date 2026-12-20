import YahooFinance from "yahoo-finance2";
import { ExtendedCookieJar } from "yahoo-finance2/lib/cookieJar";
import { DataSourceError } from "./sec-edgar.js";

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
}

export interface YahooRawChartResult {
  meta?: YahooRawChartMeta | undefined;
  quotes: YahooRawChartQuote[];
}

interface YahooRequestOptions {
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
  ): Promise<{ quotes: unknown[] }>;
  chart(
    symbol: string,
    options: {
      period1: Date | string | number;
      period2?: Date | string | number;
      interval?: YahooPriceInterval;
    },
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
}

export interface YahooQuoteResult {
  ticker: string;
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
  ticker: string;
  range: YahooPriceRange;
  interval: YahooPriceInterval;
  currency: string | null;
  dates: string[];
  closes: number[];
  opens: (number | null)[];
  highs: (number | null)[];
  lows: (number | null)[];
  volumes: (number | null)[];
  perYear: 252;
  marketTimeKnown: boolean;
  marketSymbolKnown: boolean;
  asOf: string;
  sourceUrl: string;
}

let defaultClient: YahooFinanceClient | undefined;

function createYahooClient(): YahooFinanceClient {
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

function extractStatusCode(error: unknown): number | undefined {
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
): Promise<unknown[]> {
  try {
    if (!client.search) throw new Error("Search unavailable");
    const result = await client.search(
      query,
      { quotesCount: 12, newsCount: 0 },
      {
        fetchOptions: { signal },
      },
    );
    return result.quotes;
  } catch (error) {
    throw wrapYahooError(error, query, "标的检索");
  }
}

export async function fetchYahooPriceHistory(
  ticker: string,
  options: YahooPriceHistoryOptions = {},
): Promise<YahooPriceHistoryResult> {
  const normalizedTicker = normalizeTicker(ticker);
  const range: YahooPriceRange = options.range ?? "1y";
  const interval: YahooPriceInterval = options.interval ?? "1d";
  const client = options.client ?? getDefaultClient();
  const now = options.now ?? (() => new Date());
  const period2 = now();
  const period1 = computePeriodStart(range, period2);

  let raw: YahooRawChartResult;
  try {
    raw = await client.chart(normalizedTicker, {
      period1,
      period2,
      interval,
    });
  } catch (error) {
    throw wrapYahooError(error, normalizedTicker, "历史行情");
  }

  const byDate = new Map<
    string,
    {
      close: number;
      open: number | null;
      high: number | null;
      low: number | null;
      volume: number | null;
    }
  >();

  for (const row of raw?.quotes ?? []) {
    const date = toIsoDate(row.date);
    const close = toFiniteNumberOrNull(row.close);
    if (!date || close === null || close <= 0) {
      continue;
    }
    byDate.set(date, {
      close,
      open: toFiniteNumberOrNull(row.open),
      high: toFiniteNumberOrNull(row.high),
      low: toFiniteNumberOrNull(row.low),
      volume: toFiniteNumberOrNull(row.volume),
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

  const resolvedTicker = raw.meta?.symbol?.trim().toUpperCase() || normalizedTicker;
  const currency =
    typeof raw.meta?.currency === "string" && raw.meta.currency.length > 0
      ? raw.meta.currency
      : null;

  const marketTime = toIsoTimestamp(raw.meta?.regularMarketTime);
  return {
    ticker: resolvedTicker,
    marketSymbolKnown: Boolean(raw.meta?.symbol?.trim()),
    range,
    interval,
    currency,
    dates,
    closes,
    opens,
    highs,
    lows,
    volumes,
    perYear: 252,
    asOf: marketTime ?? period2.toISOString(),
    marketTimeKnown: marketTime !== undefined,
    sourceUrl: `https://finance.yahoo.com/quote/${encodeURIComponent(normalizedTicker)}/history`,
  };
}

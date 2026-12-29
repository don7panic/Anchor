import { DataSourceError } from "./data-source-error.js";
import {
  type ParquetPriceRow,
  ParquetPriceStore,
  computeRangeStartDate,
} from "./parquet-price-store.js";
import type { PerHostRateLimiter } from "./rate-limiter.js";
import { safeFetchJson } from "./safe-fetch.js";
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

export const CRYPTO_REST_TIMEOUT_MS = 3_500;

const OKX_API_BASE = "https://www.okx.com/api/v5/market";
const BINANCE_API_BASE = "https://api.binance.com/api/v3";

const OKX_CANDLES_LIMIT = 300;
const OKX_HISTORY_CANDLES_LIMIT = 100;
const MAX_OKX_HISTORY_PAGES = 12;

const BINANCE_KLINES_LIMIT = 1_000;
const MAX_BINANCE_PAGES = 6;

const MS_PER_DAY = 86_400_000;

export type CryptoRestProviderId = "okx" | "binance";

export interface CryptoRestOptions {
  timeoutMs?: number | undefined;
  now?: (() => Date) | undefined;
  signal?: AbortSignal | undefined;
  fetchImpl?: typeof fetch | undefined;
  rateLimiter?: PerHostRateLimiter | undefined;
  skipRateLimit?: boolean | undefined;
  minIntervalMs?: number | undefined;
}

export interface CryptoPriceHistoryOptions extends CryptoRestOptions {
  range?: YahooPriceRange | undefined;
  interval?: YahooPriceInterval | undefined;
  parquetCacheDir?: string | null | undefined;
  parquetFreshnessMs?: number | undefined;
}

export interface CryptoQuoteResult extends YahooQuoteResult {
  provider: CryptoRestProviderId;
  upstreamSymbol: string;
  currency: "USDT";
}

export interface CryptoPriceHistoryResult extends YahooPriceHistoryResult {
  provider: CryptoRestProviderId;
  upstreamSymbol: string;
  currency: "USDT";
  cutoffClosed: boolean;
}

interface CryptoBarPoint {
  date: string;
  openTimeMs: number;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number;
  volume: number | null;
  closed: boolean;
}

interface OkxResponse<T> {
  code?: unknown;
  msg?: unknown;
  data?: T;
}

interface OkxTickerItem {
  instId?: unknown;
  last?: unknown;
  open24h?: unknown;
  ts?: unknown;
}

interface BinanceErrorPayload {
  code?: unknown;
  msg?: unknown;
}

interface BinanceTicker24hr {
  symbol?: unknown;
  lastPrice?: unknown;
  priceChangePercent?: unknown;
  closeTime?: unknown;
  code?: unknown;
  msg?: unknown;
}

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parsePositiveTimestampMs(value: unknown): number | null {
  const num = parseFiniteNumber(value);
  if (num === null || num <= 0) return null;
  const ms = Math.trunc(num);
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? ms : null;
}

function toUtcIsoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function parseCryptoSymbol(
  ticker: string,
  provider: CryptoRestProviderId,
  source: string,
): { normalized: NormalizedSymbol; upstreamSymbol: string } {
  const normalized = normalizeSymbol(ticker);
  const upstreamSymbol =
    provider === "okx" ? normalized.providers.okx : normalized.providers.binance;
  if (normalized.market !== "crypto" || !upstreamSymbol) {
    const label = provider === "okx" ? "OKX" : "Binance";
    throw new DataSourceError({
      source,
      message: `${label} only supports crypto symbols, received "${normalized.canonical}" (${normalized.market}).`,
      guidance: `${label} 公开行情源仅支持加密货币标的（例如 BTC-USD、ETH-USDT）。`,
    });
  }
  return { normalized, upstreamSymbol };
}

function resolveOkxBar(interval: YahooPriceInterval, source: string): string {
  switch (interval) {
    case "1d":
      return "1Dutc";
    case "1wk":
      return "1Wutc";
    case "1mo":
      return "1Mutc";
    default:
      throw new DataSourceError({
        source,
        message: `OKX does not support interval "${interval}".`,
        guidance: "OKX 加密货币历史 K 线仅支持 1d、1wk、1mo 周期。",
      });
  }
}

function resolveBinanceInterval(interval: YahooPriceInterval, source: string): string {
  switch (interval) {
    case "1d":
      return "1d";
    case "1wk":
      return "1w";
    case "1mo":
      return "1M";
    default:
      throw new DataSourceError({
        source,
        message: `Binance does not support interval "${interval}".`,
        guidance: "Binance 加密货币历史 K 线仅支持 1d、1wk、1mo 周期。",
      });
  }
}

function estimateRequiredBars(
  interval: YahooPriceInterval,
  period1Ms: number,
  period2Ms: number,
): number {
  const spanDays = Math.max(1, Math.ceil((period2Ms - period1Ms) / MS_PER_DAY));
  if (interval === "1wk") return Math.ceil(spanDays / 7) + 2;
  if (interval === "1mo") return Math.ceil(spanDays / 30) + 2;
  return spanDays + 2;
}

function buildSafeFetchOptions(source: string, options: CryptoRestOptions) {
  return {
    source,
    timeoutMs: options.timeoutMs ?? CRYPTO_REST_TIMEOUT_MS,
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
    ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.rateLimiter !== undefined ? { rateLimiter: options.rateLimiter } : {}),
    ...(options.skipRateLimit !== undefined ? { skipRateLimit: options.skipRateLimit } : {}),
    ...(options.minIntervalMs !== undefined ? { minIntervalMs: options.minIntervalMs } : {}),
  };
}

function createParquetStore(
  provider: CryptoRestProviderId,
  interval: YahooPriceInterval,
  options: CryptoPriceHistoryOptions,
): ParquetPriceStore | undefined {
  if (interval !== "1d") return undefined;
  if (options.parquetCacheDir === undefined && options.fetchImpl !== undefined) {
    return undefined;
  }
  return new ParquetPriceStore({
    provider,
    cacheDir: options.parquetCacheDir,
    freshnessMs: options.parquetFreshnessMs,
  });
}

function mergeBar(byDate: Map<string, CryptoBarPoint>, bar: CryptoBarPoint): void {
  const existing = byDate.get(bar.date);
  if (!existing || bar.openTimeMs >= existing.openTimeMs) {
    byDate.set(bar.date, bar);
  }
}

function buildCryptoPriceHistoryResult(params: {
  provider: CryptoRestProviderId;
  normalized: NormalizedSymbol;
  upstreamSymbol: string;
  range: YahooPriceRange;
  interval: YahooPriceInterval;
  byDate: Map<string, CryptoBarPoint>;
  asOf: string;
  marketTimeKnown: boolean;
  marketSymbolKnown: boolean;
}): CryptoPriceHistoryResult {
  const {
    provider,
    normalized,
    upstreamSymbol,
    range,
    interval,
    byDate,
    asOf,
    marketTimeKnown,
    marketSymbolKnown,
  } = params;

  const sortedDates = [...byDate.keys()].sort();
  if (sortedDates.length === 0) {
    throw new DataSourceError({
      source: `${provider}:price_history`,
      message: `${provider.toUpperCase()} returned no valid price history for "${normalized.canonical}".`,
      guidance: `未获取到 ${normalized.canonical} 在区间 ${range} 内的有效历史 K 线，请稍后重试或切换数据源。`,
    });
  }

  const perYear = observationsPerYear(interval, true);
  const dates: string[] = [];
  const closes: number[] = [];
  const opens: (number | null)[] = [];
  const highs: (number | null)[] = [];
  const lows: (number | null)[] = [];
  const volumes: (number | null)[] = [];
  const status: BarStatus[] = [];

  const latestClosedDate =
    sortedDates.filter((date) => byDate.get(date)?.closed === true).at(-1) ?? "";
  const latestDate = sortedDates.at(-1) ?? "";
  const latestBar = byDate.get(latestDate);
  const cutoffClosed = latestBar?.closed === true;

  const adjusted: YahooAdjustedHistory = {
    ticker: normalized.canonical,
    currency: "USDT",
    interval,
    perYear,
    priceBasis: "split_dividend_adjusted",
    exchangeTimezone: "UTC",
    marketDate: latestDate || null,
    instrumentType: "CRYPTOCURRENCY",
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

  for (const date of sortedDates) {
    const point = byDate.get(date);
    if (!point) continue;

    dates.push(date);
    closes.push(point.close);
    opens.push(point.open);
    highs.push(point.high);
    lows.push(point.low);
    volumes.push(point.volume);

    if (!point.closed) {
      status.push("incomplete");
      adjusted.coverage.excludedDates.push(date);
      continue;
    }

    const barStatus: BarStatus = date < latestClosedDate ? "final" : "provisional";
    status.push(barStatus);
    adjusted.dates.push(date);
    adjusted.closes.push(point.close);
    adjusted.opens.push(point.open !== null && point.open > 0 ? point.open : null);
    adjusted.highs.push(point.high !== null && point.high > 0 ? point.high : null);
    adjusted.lows.push(point.low !== null && point.low > 0 ? point.low : null);
    adjusted.status.push(barStatus);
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
      const isoDate = day.toISOString().slice(0, 10);
      if (!seen.has(isoDate)) {
        adjusted.coverage.possibleGapDates.push(isoDate);
      }
    }
  }

  return {
    provider,
    ticker: normalized.canonical,
    upstreamSymbol,
    range,
    interval,
    currency: "USDT",
    dates,
    closes,
    opens,
    highs,
    lows,
    volumes,
    perYear,
    priceBasis: "provider_close",
    exchangeTimezone: "UTC",
    marketDate: latestDate || null,
    instrumentType: "CRYPTOCURRENCY",
    status,
    adjusted,
    cutoffClosed,
    marketTimeKnown,
    marketSymbolKnown,
    asOf,
    sourceUrl: expectedMarketUrl(provider, normalized, "price_history"),
  };
}

async function readCachedCryptoHistory(
  parquetStore: ParquetPriceStore | undefined,
  provider: CryptoRestProviderId,
  normalized: NormalizedSymbol,
  upstreamSymbol: string,
  range: YahooPriceRange,
  interval: YahooPriceInterval,
  now: Date,
): Promise<CryptoPriceHistoryResult | null> {
  if (!parquetStore?.isEnabled()) return null;
  try {
    const cached = await parquetStore.readPriceHistory(normalized.canonical, range, now);
    if (!cached || cached.metadata.currency !== "USDT") {
      return null;
    }
    const cutoffDate = cached.metadata.cutoffDate ?? cached.rows.at(-1)?.date ?? null;
    const cutoffClosed = cached.metadata.cutoffClosed ?? true;
    const byDate = new Map<string, CryptoBarPoint>();
    for (const row of cached.rows) {
      const openTimeMs = Date.parse(`${row.date}T00:00:00.000Z`);
      const isClosed = row.adj_close !== null && !(cutoffDate === row.date && !cutoffClosed);
      mergeBar(byDate, {
        date: row.date,
        openTimeMs: Number.isFinite(openTimeMs) ? openTimeMs : 0,
        open: row.open,
        high: row.high,
        low: row.low,
        close: row.close,
        volume: row.volume,
        closed: isClosed,
      });
    }
    return buildCryptoPriceHistoryResult({
      provider,
      normalized,
      upstreamSymbol,
      range,
      interval,
      byDate,
      asOf: cached.metadata.asOf ?? new Date(cached.updatedAtMs).toISOString(),
      marketTimeKnown: cached.metadata.marketTimeKnown ?? false,
      marketSymbolKnown: cached.metadata.marketSymbolKnown ?? false,
    });
  } catch {
    return null;
  }
}

async function writeCachedCryptoHistory(
  parquetStore: ParquetPriceStore | undefined,
  result: CryptoPriceHistoryResult,
  range: YahooPriceRange,
  now: Date,
): Promise<void> {
  if (!parquetStore?.isEnabled()) return;
  const rows: ParquetPriceRow[] = [];
  for (let i = 0; i < result.dates.length; i += 1) {
    const date = result.dates[i];
    const close = result.closes[i];
    if (!date || close === undefined) continue;
    const isClosed = result.status?.[i] !== "incomplete";
    rows.push({
      date,
      open: result.opens[i] ?? null,
      high: result.highs[i] ?? null,
      low: result.lows[i] ?? null,
      close,
      adj_close: isClosed ? close : null,
      volume: result.volumes[i] ?? null,
    });
  }
  try {
    await parquetStore.upsertPriceHistory(result.ticker, rows, {
      updatedAt: now,
      metadata: {
        provider: result.provider,
        priceBasis: "provider_close",
        ticker: result.ticker,
        currency: "USDT",
        exchangeTimezone: "UTC",
        instrumentType: "CRYPTOCURRENCY",
        marketTimeKnown: result.marketTimeKnown,
        marketSymbolKnown: result.marketSymbolKnown,
        asOf: result.asOf,
        marketDate: result.marketDate ?? null,
        cutoffDate: result.dates.at(-1) ?? null,
        cutoffClosed: result.cutoffClosed,
        sessionKnown: true,
        maxCovered: range === "max",
      },
    });
  } catch {
    // Cache write failure must not fail primary market data response.
  }
}

function assertOkxSuccess<T>(payload: OkxResponse<T>, source: string, context: string): T {
  const code =
    typeof payload?.code === "string" ? payload.code.trim() : String(payload?.code ?? "");
  if (code !== "0") {
    const msg =
      typeof payload?.msg === "string" && payload.msg.trim().length > 0
        ? payload.msg
        : "unknown error";
    throw new DataSourceError({
      source,
      message: `OKX API error for ${context}: code=${code || "missing"} msg=${msg}`,
      guidance: "OKX 公开接口返回异常业务错误码，请稍后重试或切换其他数据源。",
    });
  }
  if (!Array.isArray(payload.data)) {
    throw new DataSourceError({
      source,
      message: `OKX API returned unexpected data payload for ${context}.`,
      guidance: "OKX 返回数据格式异常，请稍后重试。",
    });
  }
  return payload.data;
}

function parseOkxCandleRow(row: unknown): CryptoBarPoint | null {
  if (!Array.isArray(row) || row.length < 9) return null;
  const openTimeMs = parsePositiveTimestampMs(row[0]);
  const close = parseFiniteNumber(row[4]);
  if (openTimeMs === null || close === null || close <= 0) return null;
  const open = parseFiniteNumber(row[1]);
  const high = parseFiniteNumber(row[2]);
  const low = parseFiniteNumber(row[3]);
  const volume = parseFiniteNumber(row[5]);
  const confirm = String(row[8] ?? "");
  return {
    date: toUtcIsoDate(openTimeMs),
    openTimeMs,
    open,
    high,
    low,
    close,
    volume,
    closed: confirm === "1",
  };
}

export async function fetchOkxQuote(
  ticker: string,
  options: CryptoRestOptions = {},
): Promise<CryptoQuoteResult> {
  const source = "okx:quote";
  const { normalized, upstreamSymbol: instId } = parseCryptoSymbol(ticker, "okx", source);
  const url = `${OKX_API_BASE}/ticker?instId=${encodeURIComponent(instId)}`;
  const payload = await safeFetchJson<OkxResponse<OkxTickerItem[]>>(
    url,
    buildSafeFetchOptions(source, options),
  );
  const rows = assertOkxSuccess(payload, source, instId);
  const item = rows[0];
  if (!item || typeof item !== "object") {
    throw new DataSourceError({
      source,
      message: `OKX returned empty ticker data for "${instId}".`,
      guidance: `OKX 未返回 ${normalized.canonical}（${instId}）的实时报价，请确认交易对是否存在。`,
    });
  }

  const price = parseFiniteNumber(item.last);
  if (price === null || price <= 0) {
    throw new DataSourceError({
      source,
      message: `OKX returned invalid last price for "${instId}".`,
      guidance: `OKX 返回的 ${normalized.canonical} 最新成交价无效，请稍后重试。`,
    });
  }

  const open24h = parseFiniteNumber(item.open24h);
  const changePercent =
    open24h !== null && open24h > 0 ? ((price - open24h) / open24h) * 100 : null;
  const tsMs = parsePositiveTimestampMs(item.ts);
  const now = options.now ?? (() => new Date());
  const returnedInstId = typeof item.instId === "string" ? item.instId.trim().toUpperCase() : "";

  return {
    provider: "okx",
    ticker: normalized.canonical,
    upstreamSymbol: instId,
    shortName: normalized.baseCode,
    longName: `${normalized.baseCode}/USDT (OKX)`,
    price,
    currency: "USDT",
    changePercent,
    marketCap: null,
    marketSymbolKnown: returnedInstId === instId,
    marketTimeKnown: tsMs !== null,
    asOf: tsMs !== null ? new Date(tsMs).toISOString() : now().toISOString(),
    sourceUrl: expectedMarketUrl("okx", normalized, "quote"),
  };
}

export async function fetchOkxPriceHistory(
  ticker: string,
  options: CryptoPriceHistoryOptions = {},
): Promise<CryptoPriceHistoryResult> {
  const source = "okx:price_history";
  const { normalized, upstreamSymbol: instId } = parseCryptoSymbol(ticker, "okx", source);
  const range: YahooPriceRange = options.range ?? "1y";
  const interval: YahooPriceInterval = options.interval ?? "1d";
  const bar = resolveOkxBar(interval, source);
  const now = (options.now ?? (() => new Date()))();
  const period1Date = computeRangeStartDate(range, now);
  const period2Date = toUtcIsoDate(now.getTime());
  const period1Ms = Date.parse(`${period1Date}T00:00:00.000Z`);
  const period2Ms = now.getTime();

  const parquetStore = createParquetStore("okx", interval, options);
  const cached = await readCachedCryptoHistory(
    parquetStore,
    "okx",
    normalized,
    instId,
    range,
    interval,
    now,
  );
  if (cached) return cached;

  const estimatedBars = estimateRequiredBars(interval, period1Ms, period2Ms);
  const candlesLimit = Math.min(OKX_CANDLES_LIMIT, Math.max(estimatedBars, 10));
  const fetchOpts = buildSafeFetchOptions(source, options);

  const candlesUrl = `${OKX_API_BASE}/candles?instId=${encodeURIComponent(instId)}&bar=${encodeURIComponent(bar)}&limit=${candlesLimit}`;
  const firstPayload = await safeFetchJson<OkxResponse<unknown[]>>(candlesUrl, fetchOpts);
  const firstRows = assertOkxSuccess(firstPayload, source, instId);

  const byDate = new Map<string, CryptoBarPoint>();
  let earliestTs: number | null = null;
  let latestTs: number | null = null;

  for (const rawRow of firstRows) {
    const parsed = parseOkxCandleRow(rawRow);
    if (!parsed) continue;
    if (earliestTs === null || parsed.openTimeMs < earliestTs) {
      earliestTs = parsed.openTimeMs;
    }
    if (latestTs === null || parsed.openTimeMs > latestTs) {
      latestTs = parsed.openTimeMs;
    }
    if (parsed.date >= period1Date && parsed.date <= period2Date) {
      mergeBar(byDate, parsed);
    }
  }

  const needsHistoryPaging =
    firstRows.length > 0 &&
    earliestTs !== null &&
    earliestTs > period1Ms &&
    (estimatedBars > OKX_CANDLES_LIMIT || firstRows.length >= OKX_CANDLES_LIMIT);

  if (needsHistoryPaging && earliestTs !== null) {
    const seenAfter = new Set<string>();
    let cursorTs: number = earliestTs;

    for (let pageIndex = 0; pageIndex < MAX_OKX_HISTORY_PAGES; pageIndex += 1) {
      const afterParam = String(cursorTs);
      if (seenAfter.has(afterParam)) break;
      seenAfter.add(afterParam);

      const historyUrl = `${OKX_API_BASE}/history-candles?instId=${encodeURIComponent(instId)}&bar=${encodeURIComponent(bar)}&limit=${OKX_HISTORY_CANDLES_LIMIT}&after=${encodeURIComponent(afterParam)}`;
      const pagePayload = await safeFetchJson<OkxResponse<unknown[]>>(historyUrl, fetchOpts);
      const pageRows = assertOkxSuccess(pagePayload, source, instId);
      if (pageRows.length === 0) break;

      let pageEarliest: number | null = null;
      for (const rawRow of pageRows) {
        const parsed = parseOkxCandleRow(rawRow);
        if (!parsed) continue;
        if (pageEarliest === null || parsed.openTimeMs < pageEarliest) {
          pageEarliest = parsed.openTimeMs;
        }
        if (latestTs === null || parsed.openTimeMs > latestTs) {
          latestTs = parsed.openTimeMs;
        }
        if (parsed.date >= period1Date && parsed.date <= period2Date) {
          mergeBar(byDate, parsed);
        }
      }

      if (pageEarliest === null || pageEarliest >= cursorTs) break;
      cursorTs = pageEarliest;
      if (cursorTs <= period1Ms || pageRows.length < OKX_HISTORY_CANDLES_LIMIT) break;
    }
  }

  const result = buildCryptoPriceHistoryResult({
    provider: "okx",
    normalized,
    upstreamSymbol: instId,
    range,
    interval,
    byDate,
    asOf: latestTs !== null ? new Date(latestTs).toISOString() : now.toISOString(),
    marketTimeKnown: latestTs !== null,
    marketSymbolKnown: true,
  });

  await writeCachedCryptoHistory(parquetStore, result, range, now);
  return result;
}

function extractBinanceError(payload: unknown): { code: number; msg: string } | null {
  if (
    payload !== null &&
    typeof payload === "object" &&
    !Array.isArray(payload) &&
    typeof (payload as BinanceErrorPayload).code === "number" &&
    (payload as BinanceErrorPayload).code !== 0
  ) {
    const rawMsg = (payload as BinanceErrorPayload).msg;
    const msg = typeof rawMsg === "string" && rawMsg.trim().length > 0 ? rawMsg : "unknown error";
    return { code: (payload as BinanceErrorPayload).code as number, msg };
  }
  return null;
}

function parseBinanceKlineRow(
  row: unknown,
  nowMs: number,
): { bar: CryptoBarPoint; closeTimeMs: number } | null {
  if (!Array.isArray(row) || row.length < 7) return null;
  const openTimeMs = parsePositiveTimestampMs(row[0]);
  const close = parseFiniteNumber(row[4]);
  const closeTimeMs = parsePositiveTimestampMs(row[6]);
  if (openTimeMs === null || close === null || close <= 0 || closeTimeMs === null) {
    return null;
  }
  return {
    bar: {
      date: toUtcIsoDate(openTimeMs),
      openTimeMs,
      open: parseFiniteNumber(row[1]),
      high: parseFiniteNumber(row[2]),
      low: parseFiniteNumber(row[3]),
      close,
      volume: parseFiniteNumber(row[5]),
      closed: closeTimeMs <= nowMs,
    },
    closeTimeMs,
  };
}

export async function fetchBinanceQuote(
  ticker: string,
  options: CryptoRestOptions = {},
): Promise<CryptoQuoteResult> {
  const source = "binance:quote";
  const { normalized, upstreamSymbol: binanceSymbol } = parseCryptoSymbol(
    ticker,
    "binance",
    source,
  );
  const url = `${BINANCE_API_BASE}/ticker/24hr?symbol=${encodeURIComponent(binanceSymbol)}`;
  const payload = await safeFetchJson<BinanceTicker24hr>(
    url,
    buildSafeFetchOptions(source, options),
  );

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new DataSourceError({
      source,
      message: `Binance returned unexpected ticker payload for "${binanceSymbol}".`,
      guidance: "Binance 返回数据格式异常，请稍后重试。",
    });
  }

  const apiError = extractBinanceError(payload);
  if (apiError) {
    throw new DataSourceError({
      source,
      message: `Binance API error for "${binanceSymbol}": code=${apiError.code} msg=${apiError.msg}`,
      guidance: "Binance 公开接口返回异常业务错误码，请稍后重试或切换其他数据源。",
    });
  }

  const price = parseFiniteNumber(payload.lastPrice);
  if (price === null || price <= 0) {
    throw new DataSourceError({
      source,
      message: `Binance returned invalid lastPrice for "${binanceSymbol}".`,
      guidance: `Binance 返回的 ${normalized.canonical} 最新成交价无效，请稍后重试。`,
    });
  }

  const changePercent = parseFiniteNumber(payload.priceChangePercent);
  const closeTimeMs = parsePositiveTimestampMs(payload.closeTime);
  const now = options.now ?? (() => new Date());
  const returnedSymbol =
    typeof payload.symbol === "string" ? payload.symbol.trim().toUpperCase() : "";

  return {
    provider: "binance",
    ticker: normalized.canonical,
    upstreamSymbol: binanceSymbol,
    shortName: normalized.baseCode,
    longName: `${normalized.baseCode}/USDT (Binance)`,
    price,
    currency: "USDT",
    changePercent,
    marketCap: null,
    marketSymbolKnown: returnedSymbol === binanceSymbol,
    marketTimeKnown: closeTimeMs !== null,
    asOf: closeTimeMs !== null ? new Date(closeTimeMs).toISOString() : now().toISOString(),
    sourceUrl: expectedMarketUrl("binance", normalized, "quote"),
  };
}

export async function fetchBinancePriceHistory(
  ticker: string,
  options: CryptoPriceHistoryOptions = {},
): Promise<CryptoPriceHistoryResult> {
  const source = "binance:price_history";
  const { normalized, upstreamSymbol: binanceSymbol } = parseCryptoSymbol(
    ticker,
    "binance",
    source,
  );
  const range: YahooPriceRange = options.range ?? "1y";
  const interval: YahooPriceInterval = options.interval ?? "1d";
  const binanceInterval = resolveBinanceInterval(interval, source);
  const now = (options.now ?? (() => new Date()))();
  const nowMs = now.getTime();
  const period1Date = computeRangeStartDate(range, now);
  const period2Date = toUtcIsoDate(nowMs);
  const period1Ms = Date.parse(`${period1Date}T00:00:00.000Z`);
  const period2Ms = nowMs;

  const parquetStore = createParquetStore("binance", interval, options);
  const cached = await readCachedCryptoHistory(
    parquetStore,
    "binance",
    normalized,
    binanceSymbol,
    range,
    interval,
    now,
  );
  if (cached) return cached;

  const fetchOpts = buildSafeFetchOptions(source, options);
  const byDate = new Map<string, CryptoBarPoint>();
  let cursorStart = period1Ms;
  let latestCloseTimeMs: number | null = null;

  for (let pageIndex = 0; pageIndex < MAX_BINANCE_PAGES; pageIndex += 1) {
    const url = `${BINANCE_API_BASE}/klines?symbol=${encodeURIComponent(binanceSymbol)}&interval=${encodeURIComponent(binanceInterval)}&startTime=${cursorStart}&endTime=${period2Ms}&limit=${BINANCE_KLINES_LIMIT}`;
    const payload = await safeFetchJson<unknown>(url, fetchOpts);

    const apiError = extractBinanceError(payload);
    if (apiError) {
      throw new DataSourceError({
        source,
        message: `Binance API error for "${binanceSymbol}": code=${apiError.code} msg=${apiError.msg}`,
        guidance: "Binance 公开接口返回异常业务错误码，请稍后重试或切换其他数据源。",
      });
    }

    if (!Array.isArray(payload)) {
      throw new DataSourceError({
        source,
        message: `Binance returned unexpected klines payload for "${binanceSymbol}".`,
        guidance: "Binance 返回数据格式异常，请稍后重试。",
      });
    }

    if (payload.length === 0) break;

    let pageLastCloseTimeMs: number | null = null;
    for (const rawRow of payload) {
      const parsed = parseBinanceKlineRow(rawRow, nowMs);
      if (!parsed) continue;
      if (pageLastCloseTimeMs === null || parsed.closeTimeMs > pageLastCloseTimeMs) {
        pageLastCloseTimeMs = parsed.closeTimeMs;
      }
      if (latestCloseTimeMs === null || parsed.closeTimeMs > latestCloseTimeMs) {
        latestCloseTimeMs = parsed.closeTimeMs;
      }
      if (parsed.bar.date >= period1Date && parsed.bar.date <= period2Date) {
        mergeBar(byDate, parsed.bar);
      }
    }

    if (
      payload.length < BINANCE_KLINES_LIMIT ||
      pageLastCloseTimeMs === null ||
      pageLastCloseTimeMs >= period2Ms ||
      pageLastCloseTimeMs >= nowMs
    ) {
      break;
    }

    const nextStart = pageLastCloseTimeMs + 1;
    if (nextStart <= cursorStart) break;
    cursorStart = nextStart;
  }

  const result = buildCryptoPriceHistoryResult({
    provider: "binance",
    normalized,
    upstreamSymbol: binanceSymbol,
    range,
    interval,
    byDate,
    asOf:
      latestCloseTimeMs !== null
        ? new Date(Math.min(latestCloseTimeMs, nowMs)).toISOString()
        : now.toISOString(),
    marketTimeKnown: latestCloseTimeMs !== null,
    marketSymbolKnown: true,
  });

  await writeCachedCryptoHistory(parquetStore, result, range, now);
  return result;
}

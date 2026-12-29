import { DataSourceError } from "./data-source-error.js";
import {
  type ParquetPriceRow,
  ParquetPriceStore,
  computeRangeStartDate,
} from "./parquet-price-store.js";
import type { PerHostRateLimiter } from "./rate-limiter.js";
import { safeFetchText } from "./safe-fetch.js";
import { expectedMarketUrl, normalizeSymbol } from "./symbol-normalizer.js";
import type { BarStatus, YahooPriceInterval, YahooPriceRange } from "./yahoo.js";

export const SINA_US_SOURCE = "sina:price_history";
const SINA_PROVIDER = "sina";
const SINA_REFERER = "https://stock.finance.sina.com.cn/";
const SINA_US_DAILY_ENDPOINT =
  "https://stock.finance.sina.com.cn/usstock/api/jsonp_v2.php/var%20x=/US_MinKService.getDailyK";
const NY_TIMEZONE = "America/New_York";
const NY_CLOSE_HOUR = 16;
const NY_CLOSE_MINUTE_BUFFER = 5;
const NY_CLOSE_MINUTES_THRESHOLD = NY_CLOSE_HOUR * 60 + NY_CLOSE_MINUTE_BUFFER;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const JSONP_PAYLOAD_RE =
  /^(?:\/\*[\s\S]*?\*\/\s*)?(?:var\s+)?[A-Za-z_$][A-Za-z0-9_$.]*\s*(?:=\s*\(([\s\S]*)\)|=\s*(\[[\s\S]*\]|null)|\(([\s\S]*)\))\s*;?\s*$/;

const nyPartsFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: NY_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export interface SinaUsDailyBar {
  date: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number;
  volume: number | null;
}

export interface SinaUsPriceHistoryOptions {
  range?: YahooPriceRange | undefined;
  interval?: YahooPriceInterval | undefined;
  startDate?: string | undefined;
  endDate?: string | undefined;
  now?: (() => Date) | undefined;
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
  maxBytes?: number | undefined;
  fetchImpl?: typeof fetch | undefined;
  rateLimiter?: PerHostRateLimiter | undefined;
  skipRateLimit?: boolean | undefined;
  minIntervalMs?: number | undefined;
  parquetCacheDir?: string | null | undefined;
  parquetFreshnessMs?: number | undefined;
}

export interface SinaUsPriceHistoryResult {
  provider: "sina";
  ticker: string;
  upstreamSymbol: string;
  range: YahooPriceRange;
  interval: "1d";
  currency: "USD";
  dates: string[];
  closes: number[];
  opens: (number | null)[];
  highs: (number | null)[];
  lows: (number | null)[];
  volumes: (number | null)[];
  perYear: number;
  priceBasis: "unadjusted";
  volumeUnit: "shares";
  exchangeTimezone: string;
  marketDate: string | null;
  cutoffDate: string;
  cutoffClosed: boolean;
  instrumentType: "EQUITY";
  status: BarStatus[];
  excludedDates?: string[];
  adjusted?: undefined;
  marketTimeKnown: boolean;
  marketSymbolKnown: boolean;
  asOf: string;
  sourceUrl: string;
}

interface NyLocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  date: string;
}

function getNyLocalParts(instant: Date): NyLocalParts {
  const parts = nyPartsFormatter.formatToParts(instant);
  const read = (type: Intl.DateTimeFormatPartTypes): number => {
    const raw = parts.find((part) => part.type === type)?.value;
    return Number(raw ?? "0");
  };
  const year = read("year");
  const month = read("month");
  const day = read("day");
  const rawHour = read("hour");
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = read("minute");
  const second = read("second");
  const date = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { year, month, day, hour, minute, second, date };
}

function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isIsoDateWeekend(isoDate: string): boolean {
  const day = new Date(`${isoDate}T00:00:00.000Z`).getUTCDay();
  return day === 0 || day === 6;
}

/** Convert an America/New_York wall-clock timestamp (YYYY-MM-DD HH:MM) into UTC ISO string. */
export function nyLocalToUtcIso(isoDate: string, hour: number, minute: number): string {
  if (!isValidIsoDate(isoDate)) {
    throw new DataSourceError({
      source: SINA_US_SOURCE,
      message: `Invalid date for New York timezone conversion: "${isoDate}".`,
      guidance: "日期格式无效，请使用 YYYY-MM-DD。",
    });
  }
  const year = Number(isoDate.slice(0, 4));
  const month = Number(isoDate.slice(5, 7));
  const day = Number(isoDate.slice(8, 10));
  const guessMs = Date.UTC(year, month - 1, day, hour, minute, 0);

  const p1 = getNyLocalParts(new Date(guessMs));
  const represented1 = Date.UTC(p1.year, p1.month - 1, p1.day, p1.hour, p1.minute, p1.second);
  const offset1 = represented1 - guessMs;

  const candidateMs = guessMs - offset1;
  const p2 = getNyLocalParts(new Date(candidateMs));
  const represented2 = Date.UTC(p2.year, p2.month - 1, p2.day, p2.hour, p2.minute, p2.second);
  const offset2 = represented2 - candidateMs;

  return new Date(guessMs - offset2).toISOString();
}

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parsePositiveNumber(value: unknown): number | null {
  const num = parseFiniteNumber(value);
  return num !== null && num > 0 ? num : null;
}

function parseNonNegativeNumber(value: unknown): number | null {
  const num = parseFiniteNumber(value);
  return num !== null && num >= 0 ? num : null;
}

export function parseSinaUsJsonp(rawText: string, ticker?: string): SinaUsDailyBar[] {
  const label = ticker ? ` (${ticker})` : "";
  const trimmed = rawText.trim();
  const match = JSONP_PAYLOAD_RE.exec(trimmed);
  const inner = (match?.[1] ?? match?.[2] ?? match?.[3])?.trim();

  if (!inner) {
    throw new DataSourceError({
      source: SINA_US_SOURCE,
      message: `Malformed Sina US JSONP payload${label}.`,
      guidance: "新浪美股日线返回内容格式异常，请稍后重试或切换 Yahoo 数据源。",
    });
  }

  if (inner === "null") {
    return [];
  }

  if (!inner.startsWith("[") || !inner.endsWith("]")) {
    throw new DataSourceError({
      source: SINA_US_SOURCE,
      message: `Unexpected non-array Sina US JSONP payload${label}.`,
      guidance: "新浪美股日线返回内容格式异常，请稍后重试或切换 Yahoo 数据源。",
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(inner);
  } catch (cause) {
    throw new DataSourceError({
      source: SINA_US_SOURCE,
      message: `Failed to parse Sina US JSONP JSON body${label}: ${cause instanceof Error ? cause.message : String(cause)}`,
      guidance: "新浪美股日线返回内容无法解析，请稍后重试或切换 Yahoo 数据源。",
      cause,
    });
  }

  if (!Array.isArray(parsed)) {
    throw new DataSourceError({
      source: SINA_US_SOURCE,
      message: `Sina US JSONP payload is not an array${label}.`,
      guidance: "新浪美股日线返回内容格式异常，请稍后重试或切换 Yahoo 数据源。",
    });
  }

  const byDate = new Map<string, SinaUsDailyBar>();
  for (const item of parsed) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new DataSourceError({
        source: SINA_US_SOURCE,
        message: `Sina US JSONP entry is not a record object${label}.`,
        guidance: "新浪美股日线返回数据项异常，请稍后重试或切换 Yahoo 数据源。",
      });
    }
    const record = item as Record<string, unknown>;
    const dateRaw = record.d;
    if (typeof dateRaw !== "string" || !isValidIsoDate(dateRaw)) {
      continue;
    }
    const close = parsePositiveNumber(record.c);
    if (close === null) {
      continue;
    }
    byDate.set(dateRaw, {
      date: dateRaw,
      open: parsePositiveNumber(record.o),
      high: parsePositiveNumber(record.h),
      low: parsePositiveNumber(record.l),
      close,
      volume: parseNonNegativeNumber(record.v),
    });
  }

  return [...byDate.keys()]
    .sort()
    .map((date) => byDate.get(date))
    .filter((bar): bar is SinaUsDailyBar => bar !== undefined);
}

interface PartitionedBars {
  closedBars: SinaUsDailyBar[];
  excludedDates: string[];
  todayNyDate: string;
  cutoffDate: string;
  cutoffClosed: boolean;
}

function partitionByNyClose(bars: readonly SinaUsDailyBar[], now: Date): PartitionedBars {
  const nyNow = getNyLocalParts(now);
  const todayNyDate = nyNow.date;
  const isTodayWeekend = isIsoDateWeekend(todayNyDate);
  const isAfterCloseBuffer = nyNow.hour * 60 + nyNow.minute >= NY_CLOSE_MINUTES_THRESHOLD;

  const closedBars: SinaUsDailyBar[] = [];
  const excludedDates: string[] = [];

  for (const bar of bars) {
    if (bar.date > todayNyDate) {
      excludedDates.push(bar.date);
      continue;
    }
    if (bar.date === todayNyDate && (!isAfterCloseBuffer || isTodayWeekend)) {
      excludedDates.push(bar.date);
      continue;
    }
    closedBars.push(bar);
  }

  const latestClosedDate = closedBars.at(-1)?.date;
  const cutoffClosed = isTodayWeekend ? true : isAfterCloseBuffer;
  const cutoffDate = cutoffClosed
    ? isTodayWeekend
      ? (latestClosedDate ?? todayNyDate)
      : todayNyDate
    : todayNyDate;

  return {
    closedBars,
    excludedDates,
    todayNyDate,
    cutoffDate,
    cutoffClosed,
  };
}

function buildResult(params: {
  ticker: string;
  upstreamSymbol: string;
  range: YahooPriceRange;
  perYear: number;
  sourceUrl: string;
  closedBars: readonly SinaUsDailyBar[];
  excludedDates: readonly string[];
  startDate: string;
  endDate: string | undefined;
  cutoffDate: string;
  cutoffClosed: boolean;
}): SinaUsPriceHistoryResult {
  const sliced = params.closedBars.filter(
    (bar) =>
      bar.date >= params.startDate && (params.endDate === undefined || bar.date <= params.endDate),
  );

  if (sliced.length === 0) {
    throw new DataSourceError({
      source: SINA_US_SOURCE,
      message: `Sina US returned no closed daily bars for ${params.ticker} in range ${params.range}.`,
      guidance: "新浪美股在指定区间内无已收盘日线数据，请调整时间范围或切换 Yahoo 数据源。",
    });
  }

  const dates: string[] = [];
  const closes: number[] = [];
  const opens: (number | null)[] = [];
  const highs: (number | null)[] = [];
  const lows: (number | null)[] = [];
  const volumes: (number | null)[] = [];
  const status: BarStatus[] = [];

  for (let i = 0; i < sliced.length; i += 1) {
    const bar = sliced[i];
    if (!bar) continue;
    dates.push(bar.date);
    closes.push(bar.close);
    opens.push(bar.open);
    highs.push(bar.high);
    lows.push(bar.low);
    volumes.push(bar.volume);
    status.push(i === sliced.length - 1 ? "provisional" : "final");
  }

  const marketDate = dates.at(-1) ?? null;
  const asOf = nyLocalToUtcIso(marketDate ?? params.cutoffDate, NY_CLOSE_HOUR, 0);
  const relevantExcluded = params.excludedDates.filter(
    (date) => date >= params.startDate && (params.endDate === undefined || date <= params.endDate),
  );

  return {
    provider: SINA_PROVIDER,
    ticker: params.ticker,
    upstreamSymbol: params.upstreamSymbol,
    range: params.range,
    interval: "1d",
    currency: "USD",
    dates,
    closes,
    opens,
    highs,
    lows,
    volumes,
    perYear: params.perYear,
    priceBasis: "unadjusted",
    volumeUnit: "shares",
    exchangeTimezone: NY_TIMEZONE,
    marketDate,
    cutoffDate: params.cutoffDate,
    cutoffClosed: params.cutoffClosed,
    instrumentType: "EQUITY",
    status,
    ...(relevantExcluded.length > 0 ? { excludedDates: relevantExcluded } : {}),
    marketTimeKnown: true,
    marketSymbolKnown: true,
    asOf,
    sourceUrl: params.sourceUrl,
  };
}

function validateDateOverride(value: string | undefined, label: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isValidIsoDate(value)) {
    throw new DataSourceError({
      source: SINA_US_SOURCE,
      message: `Invalid ${label} "${value}". Expected YYYY-MM-DD.`,
      guidance: "请提供合法的 ISO 日期（YYYY-MM-DD）。",
    });
  }
  return value;
}

export async function fetchSinaUsPriceHistory(
  ticker: string,
  options: SinaUsPriceHistoryOptions = {},
): Promise<SinaUsPriceHistoryResult> {
  const normalized = normalizeSymbol(ticker);
  const sinaSymbol = normalized.providers.sinaUs;
  if (normalized.market !== "us_equity" || !sinaSymbol) {
    throw new DataSourceError({
      source: SINA_US_SOURCE,
      message: `Sina US daily fallback does not support "${normalized.canonical}" (market=${normalized.market}).`,
      guidance: "新浪美股日线兜底仅支持美股标的（如 AAPL、BRK-B）。",
    });
  }

  const interval: YahooPriceInterval = options.interval ?? "1d";
  if (interval !== "1d") {
    throw new DataSourceError({
      source: SINA_US_SOURCE,
      message: `Sina US daily fallback only supports interval "1d" (received "${interval}").`,
      guidance: "新浪美股兜底仅支持日线（1d），请切换 Yahoo 获取其他周期数据。",
    });
  }

  const range: YahooPriceRange = options.range ?? "1y";
  const explicitStartDate = validateDateOverride(options.startDate, "startDate");
  const explicitEndDate = validateDateOverride(options.endDate, "endDate");
  if (
    explicitStartDate !== undefined &&
    explicitEndDate !== undefined &&
    explicitStartDate > explicitEndDate
  ) {
    throw new DataSourceError({
      source: SINA_US_SOURCE,
      message: `Invalid date range: startDate "${explicitStartDate}" is after endDate "${explicitEndDate}".`,
      guidance: "开始日期不能晚于结束日期。",
    });
  }

  const now = options.now ?? (() => new Date());
  const currentTime = now();
  const startDate = explicitStartDate ?? computeRangeStartDate(range, currentTime);
  const sourceUrl = expectedMarketUrl(SINA_PROVIDER, normalized, "price_history");
  const hasExplicitWindow = explicitStartDate !== undefined || explicitEndDate !== undefined;

  const parquetStore =
    options.parquetCacheDir !== undefined || options.fetchImpl === undefined
      ? new ParquetPriceStore({
          provider: SINA_PROVIDER,
          cacheDir: options.parquetCacheDir,
          freshnessMs: options.parquetFreshnessMs,
        })
      : undefined;

  if (parquetStore?.isEnabled() && !hasExplicitWindow) {
    try {
      const cached = await parquetStore.readPriceHistory(normalized.canonical, range, currentTime);
      if (cached) {
        const nyNow = getNyLocalParts(currentTime);
        const cachedCutoffDate = cached.metadata.cutoffDate ?? null;
        const staleIntraday =
          cached.metadata.cutoffClosed === false &&
          cachedCutoffDate !== null &&
          (nyNow.date > cachedCutoffDate ||
            (nyNow.date === cachedCutoffDate &&
              nyNow.hour * 60 + nyNow.minute >= NY_CLOSE_MINUTES_THRESHOLD));

        if (!staleIntraday) {
          const cachedBars: SinaUsDailyBar[] = cached.rows.map((row) => ({
            date: row.date,
            open: row.open,
            high: row.high,
            low: row.low,
            close: row.close,
            volume: row.volume,
          }));
          const partitioned = partitionByNyClose(cachedBars, currentTime);
          if (partitioned.closedBars.length > 0) {
            return buildResult({
              ticker: normalized.canonical,
              upstreamSymbol: sinaSymbol,
              range,
              perYear: normalized.perYear,
              sourceUrl,
              closedBars: partitioned.closedBars,
              excludedDates: partitioned.excludedDates,
              startDate,
              endDate: explicitEndDate,
              cutoffDate: partitioned.cutoffDate,
              cutoffClosed: partitioned.cutoffClosed,
            });
          }
        }
      }
    } catch {
      // Cache read failure must not block live Sina request.
    }
  }

  const requestUrl = `${SINA_US_DAILY_ENDPOINT}?symbol=${encodeURIComponent(sinaSymbol)}`;
  const rawBody = await safeFetchText(requestUrl, {
    source: SINA_US_SOURCE,
    headers: { Referer: SINA_REFERER },
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
    ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.rateLimiter !== undefined ? { rateLimiter: options.rateLimiter } : {}),
    ...(options.skipRateLimit !== undefined ? { skipRateLimit: options.skipRateLimit } : {}),
    ...(options.minIntervalMs !== undefined ? { minIntervalMs: options.minIntervalMs } : {}),
  });

  const allBars = parseSinaUsJsonp(rawBody, normalized.canonical);
  if (allBars.length === 0) {
    throw new DataSourceError({
      source: SINA_US_SOURCE,
      message: `Sina US returned no daily price bars for ${normalized.canonical}.`,
      guidance: `新浪美股未返回 ${normalized.canonical} 的日线数据，请检查标的或切换 Yahoo 数据源。`,
    });
  }

  const partitioned = partitionByNyClose(allBars, currentTime);
  const result = buildResult({
    ticker: normalized.canonical,
    upstreamSymbol: sinaSymbol,
    range,
    perYear: normalized.perYear,
    sourceUrl,
    closedBars: partitioned.closedBars,
    excludedDates: partitioned.excludedDates,
    startDate,
    endDate: explicitEndDate,
    cutoffDate: partitioned.cutoffDate,
    cutoffClosed: partitioned.cutoffClosed,
  });

  if (parquetStore?.isEnabled() && partitioned.closedBars.length > 0) {
    const parquetRows: ParquetPriceRow[] = partitioned.closedBars.map((bar) => ({
      date: bar.date,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      adj_close: null,
      volume: bar.volume,
    }));
    const latestClosedDate = partitioned.closedBars.at(-1)?.date ?? null;
    const latestClosedAsOf = latestClosedDate
      ? nyLocalToUtcIso(latestClosedDate, NY_CLOSE_HOUR, 0)
      : result.asOf;
    try {
      await parquetStore.upsertPriceHistory(normalized.canonical, parquetRows, {
        updatedAt: currentTime,
        metadata: {
          provider: SINA_PROVIDER,
          priceBasis: "unadjusted",
          volumeUnit: "shares",
          ticker: normalized.canonical,
          currency: "USD",
          exchangeTimezone: NY_TIMEZONE,
          instrumentType: "EQUITY",
          marketTimeKnown: true,
          marketSymbolKnown: true,
          asOf: latestClosedAsOf,
          marketDate: latestClosedDate,
          cutoffDate: partitioned.cutoffDate,
          cutoffClosed: partitioned.cutoffClosed,
          sessionKnown: true,
          maxCovered: range === "max",
        },
      });
    } catch {
      // Cache write failure must not fail primary market data response.
    }
  }

  return result;
}

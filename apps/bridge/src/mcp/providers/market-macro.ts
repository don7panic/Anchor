import YahooFinance from "yahoo-finance2";
import { ExtendedCookieJar } from "yahoo-finance2/lib/cookieJar";
import { DataSourceError } from "./data-source-error.js";
import { type YahooProviderOptions, fetchYahooQuote } from "./yahoo.js";

export const MARKET_PRESETS = {
  major_indices: ["^GSPC", "^DJI", "^IXIC", "^RUT"],
  sector_etfs: ["XLK", "XLF", "XLE", "XLV", "XLI", "XLY", "XLP", "XLU", "XLB", "XLRE", "XLC"],
  fx_commodity: ["EURUSD=X", "JPY=X", "GC=F", "CL=F"],
} as const;

export type MarketPreset = keyof typeof MARKET_PRESETS;

export interface MarketViewOptions extends YahooProviderOptions {
  symbols?: string[];
  preset?: MarketPreset;
  screener?: string;
  limit?: number;
}

export interface MarketViewResult {
  view: "symbols" | "preset" | "screener";
  sampleScope: { kind: string; requested: string[]; returned: number; limit: number };
  observedAt: string;
  rows: Array<Record<string, unknown>>;
  coverage: { fields: string[]; missingSymbols: string[]; complete: false };
  sourceUrl: string;
  asOf: string;
}

type ScreenerClient = {
  screener: (query: unknown, options?: Record<string, unknown>) => Promise<unknown>;
};

function normalizeSymbols(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return [
    ...new Set(
      input
        .filter((value): value is string => typeof value === "string")
        .map((value) => value.trim().toUpperCase())
        .filter((value) => /^[A-Z0-9^=._-]{1,20}$/.test(value)),
    ),
  ].slice(0, 50);
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function validCurrency(value: unknown): value is string {
  return typeof value === "string" && /^[A-Z]{3}$/.test(value);
}

function validObservedAt(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 40 &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function createScreenerClient(): ScreenerClient {
  return new YahooFinance({ cookieJar: new ExtendedCookieJar() }) as unknown as ScreenerClient;
}

async function symbolsFromScreener(name: string, client: ScreenerClient): Promise<string[]> {
  const raw = await client.screener({ scrIds: name, count: 25 });
  const result = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const quotes = Array.isArray(result.quotes) ? result.quotes : [];
  return normalizeSymbols(
    quotes.map((item) =>
      item && typeof item === "object" ? (item as Record<string, unknown>).symbol : undefined,
    ),
  );
}

export async function fetchYahooMarketView(
  options: MarketViewOptions = {},
): Promise<MarketViewResult> {
  const limit = Math.min(50, Math.max(1, Math.trunc(options.limit ?? 25)));
  let requested = normalizeSymbols(options.symbols);
  let view: MarketViewResult["view"] = "symbols";
  let sampleKind = "user_symbols";
  if (!requested.length && options.preset) {
    requested = [...MARKET_PRESETS[options.preset]].slice(0, limit);
    view = "preset";
    sampleKind = options.preset;
  }
  if (!requested.length && options.screener) {
    requested = (await symbolsFromScreener(options.screener, createScreenerClient())).slice(
      0,
      limit,
    );
    view = "screener";
    sampleKind = `yahoo_screener:${options.screener}`;
  }
  if (!requested.length) {
    throw new DataSourceError({
      source: "yahoo",
      message: "市场视图需要明确 symbols、有限 preset 或 Yahoo screener。",
      guidance: "请提供用户指定的 symbols，或使用 major_indices、sector_etfs、fx_commodity。",
    });
  }

  const rows: Array<Record<string, unknown>> = [];
  const missingSymbols: string[] = [];
  for (const symbol of requested.slice(0, limit)) {
    try {
      const quote = await fetchYahooQuote(symbol, options);
      if (
        quote.ticker !== symbol ||
        quote.marketSymbolKnown !== true ||
        !validCurrency(quote.currency) ||
        quote.marketTimeKnown !== true ||
        !validObservedAt(quote.asOf)
      ) {
        missingSymbols.push(symbol);
        continue;
      }
      rows.push({
        symbol,
        shortName: quote.shortName,
        price: quote.price,
        currency: quote.currency,
        changePercent: quote.changePercent ?? null,
        marketCap: quote.marketCap ?? null,
        observedAt: quote.asOf,
        marketTimeKnown: quote.marketTimeKnown,
        marketSymbolKnown: quote.marketSymbolKnown,
      });
    } catch {
      missingSymbols.push(symbol);
    }
  }
  if (!rows.length) {
    throw new DataSourceError({
      source: "yahoo",
      message: "Yahoo 未返回市场视图的有效报价。",
      guidance: "请检查 symbols、Yahoo 可达性或限流状态。",
    });
  }
  const now = (options.now ?? (() => new Date()))().toISOString();
  return {
    view,
    sampleScope: {
      kind: sampleKind,
      requested: requested.slice(0, limit),
      returned: rows.length,
      limit,
    },
    observedAt:
      (rows.find((row) => typeof row.observedAt === "string")?.observedAt as string) ?? now,
    rows,
    coverage: {
      fields: ["symbol", "price", "currency", "changePercent", "observedAt"],
      missingSymbols,
      complete: false,
    },
    sourceUrl: "https://finance.yahoo.com/markets/",
    asOf: now,
  };
}

export type MacroSeriesId = "CUSR0000SA0" | "LNS14000000" | "DGS10" | string;

export interface MacroSeriesOptions {
  seriesId: MacroSeriesId;
  startYear?: number;
  endYear?: number;
  limit?: number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  now?: () => Date;
}

export interface MacroSeriesResult {
  seriesId: string;
  title: string;
  source: "BLS" | "Treasury";
  frequency: "monthly" | "daily";
  unit: string;
  periods: Array<{
    period: string;
    date: string;
    value: number | null;
    observationAt: string;
    releaseAt: string | null;
  }>;
  coverage: {
    requested: number;
    returned: number;
    missingPeriods: string[];
    releaseTimeKnown: false;
  };
  sourceUrl: string;
  asOf: string;
}

const BLS_SERIES: Record<string, { title: string; unit: string }> = {
  CUSR0000SA0: { title: "CPI-U all items, U.S. city average", unit: "index" },
  LNS14000000: { title: "Civilian unemployment rate", unit: "percent" },
};

function parseDate(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error(`Invalid date ${value}`);
  return date.toISOString();
}

async function fetchJson(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const response = await fetchImpl(url, signal === undefined ? init : { ...init, signal });
  if (!response.ok)
    throw new DataSourceError({
      source: "macro",
      status: response.status,
      message: `公开宏观源 HTTP ${response.status}`,
      guidance: "请稍后重试公开宏观数据源。",
    });
  const body: unknown = await response.json();
  if (!body || typeof body !== "object") throw new Error("宏观源返回了非对象响应");
  return body as Record<string, unknown>;
}

async function fetchBls(
  options: MacroSeriesOptions,
  fetchImpl: typeof fetch,
  now: string,
): Promise<MacroSeriesResult> {
  const meta = BLS_SERIES[options.seriesId];
  if (!meta)
    throw new DataSourceError({
      source: "BLS",
      message: `不支持的 BLS series id ${options.seriesId}`,
      guidance: "使用 CUSR0000SA0 或 LNS14000000。",
    });
  const endYear = options.endYear ?? new Date(now).getUTCFullYear();
  const startYear = options.startYear ?? endYear - 3;
  const sourceUrl = "https://api.bls.gov/publicAPI/v2/timeseries/data/";
  const body = await fetchJson(
    sourceUrl,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        seriesid: [options.seriesId],
        startyear: String(startYear),
        endyear: String(endYear),
      }),
    },
    fetchImpl,
    options.signal,
  );
  const series = Array.isArray(
    body.Results && typeof body.Results === "object"
      ? (body.Results as Record<string, unknown>).series
      : undefined,
  )
    ? ((body.Results as Record<string, unknown>).series as unknown[])
    : [];
  const data =
    series[0] &&
    typeof series[0] === "object" &&
    Array.isArray((series[0] as Record<string, unknown>).data)
      ? ((series[0] as Record<string, unknown>).data as unknown[])
      : [];
  const periods = data
    .flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const row = item as Record<string, unknown>;
      const year = typeof row.year === "string" ? row.year : null;
      const period = typeof row.period === "string" ? row.period : null;
      const value =
        typeof row.value === "string" && Number.isFinite(Number(row.value))
          ? Number(row.value)
          : null;
      if (!year || !period || period === "M13") return [];
      if (!/^M(?:0[1-9]|1[0-2])$/.test(period) || !/^\d{4}$/.test(year)) return [];
      const month = Number(period.slice(1));
      const date = `${year}-${String(month).padStart(2, "0")}-01`;
      return [
        {
          period: `${year}-${period}`,
          date,
          value,
          observationAt: parseDate(`${date}T00:00:00Z`),
          releaseAt: null,
        },
      ];
    })
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-(options.limit ?? 36));
  if (!periods.length)
    throw new DataSourceError({
      source: "BLS",
      message: `BLS ${options.seriesId} 返回空序列`,
      guidance: "请检查 series id、年份范围或服务限流。",
    });
  return {
    seriesId: options.seriesId,
    title: meta.title,
    source: "BLS",
    frequency: "monthly",
    unit: meta.unit,
    periods,
    coverage: {
      requested: options.limit ?? 36,
      returned: periods.length,
      missingPeriods: [],
      releaseTimeKnown: false,
    },
    sourceUrl,
    asOf: now,
  };
}

function treasuryColumn(seriesId: string): { title: string; tag: string } | null {
  const match = /^DGS(1|2|3|5|7|10|20|30)$/.exec(seriesId);
  return match ? { title: `${match[1]}-year Treasury par yield`, tag: `BC_${match[1]}YEAR` } : null;
}

async function fetchTreasury(
  options: MacroSeriesOptions,
  fetchImpl: typeof fetch,
  now: string,
): Promise<MacroSeriesResult> {
  const column = treasuryColumn(options.seriesId);
  if (!column)
    throw new DataSourceError({
      source: "Treasury",
      message: `不支持的 Treasury series id ${options.seriesId}`,
      guidance: "使用 DGS1、DGS2、DGS5、DGS10 或 DGS30。",
    });
  const sourceUrl =
    "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve";
  const response = await fetchImpl(
    sourceUrl,
    options.signal === undefined ? {} : { signal: options.signal },
  );
  if (!response.ok)
    throw new DataSourceError({
      source: "Treasury",
      status: response.status,
      message: `Treasury HTTP ${response.status}`,
      guidance: "请稍后重试 Treasury 公开 XML 源。",
    });
  const text = await response.text();
  const periods: MacroSeriesResult["periods"] = [];
  const entryPattern = /<(?:d:)?entry\b[\s\S]*?<\/(?:d:)?entry>/gi;
  for (const entry of text.match(entryPattern) ?? []) {
    const dateMatch = /<(?:d:)?NEW_DATE[^>]*>([^<]+)</i.exec(entry);
    const valueMatch = new RegExp(`<(?:d:)?${column.tag}[^>]*>([^<]+)</`, "i").exec(entry);
    if (!dateMatch || !valueMatch) continue;
    const dateParts = dateMatch[1]?.trim().split(/[\/-]/);
    if (!dateParts) continue;
    const year = dateParts[2];
    const month = dateParts[0];
    const day = dateParts[1];
    const date =
      dateParts.length === 3 && year && month && day
        ? `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`
        : dateMatch[1]?.trim();
    if (!date) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00Z`)))
      continue;
    const valueText = valueMatch[1]?.trim();
    if (valueText === undefined) continue;
    const value = Number(valueText);
    periods.push({
      period: date,
      date,
      value: Number.isFinite(value) ? value : null,
      observationAt: parseDate(`${date}T00:00:00Z`),
      releaseAt: null,
    });
  }
  const selected = periods.slice(-Math.min(options.limit ?? 30, 366));
  if (!selected.length)
    throw new DataSourceError({
      source: "Treasury",
      message: `Treasury ${options.seriesId} 返回空序列或字段格式变化`,
      guidance: "请检查 Treasury XML 字段和服务可达性。",
    });
  return {
    seriesId: options.seriesId,
    title: column.title,
    source: "Treasury",
    frequency: "daily",
    unit: "percent",
    periods: selected,
    coverage: {
      requested: options.limit ?? 30,
      returned: selected.length,
      missingPeriods: selected.filter((row) => row.value === null).map((row) => row.date),
      releaseTimeKnown: false,
    },
    sourceUrl,
    asOf: now,
  };
}

export async function fetchMacroSeries(options: MacroSeriesOptions): Promise<MacroSeriesResult> {
  const now = (options.now ?? (() => new Date()))().toISOString();
  const fetchImpl = options.fetchImpl ?? fetch;
  return BLS_SERIES[options.seriesId]
    ? fetchBls(options, fetchImpl, now)
    : fetchTreasury(options, fetchImpl, now);
}

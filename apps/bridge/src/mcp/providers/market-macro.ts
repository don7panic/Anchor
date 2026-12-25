import YahooFinance from "yahoo-finance2";
import { ExtendedCookieJar } from "yahoo-finance2/lib/cookieJar";
import { DataSourceError } from "./data-source-error.js";
import {
  type MacroFrequency,
  type MacroPeriodObservation,
  type MacroSource,
  readMacroCache,
  writeMacroCache,
} from "./macro-cache.js";
import { type YahooProviderOptions, fetchYahooQuote } from "./yahoo.js";

export const MARKET_PRESETS = {
  major_indices: ["^GSPC", "^DJI", "^IXIC", "^RUT"],
  sector_etfs: ["XLK", "XLF", "XLE", "XLV", "XLI", "XLY", "XLP", "XLU", "XLB", "XLRE", "XLC"],
  fx_commodity: ["EURUSD=X", "JPY=X", "GC=F", "CL=F"],
  vix_term_structure: ["^VIX9D", "^VIX", "^VIX3M", "^VIX6M", "^VIX1Y"],
  cross_asset: ["SPY", "QQQ", "IWM", "TLT", "IEF", "HYG", "LQD", "GLD", "USO", "UUP", "^VIX"],
  commodities: ["GC=F", "SI=F", "CL=F", "BZ=F", "NG=F", "HG=F"],
  global_indices: ["^GSPC", "^IXIC", "^FTSE", "^GDAXI", "^N225", "^HSI", "000001.SS"],
} as const;

export type MarketPreset = keyof typeof MARKET_PRESETS;

export const MARKET_PRESET_NAMES = Object.keys(MARKET_PRESETS) as [MarketPreset, ...MarketPreset[]];

export type VixTermRegime = "contango" | "backwardation" | "flat" | "unknown";

export type VixTermSymbol = "^VIX9D" | "^VIX" | "^VIX3M" | "^VIX6M" | "^VIX1Y";

export interface VixTermStructurePoint {
  symbol: VixTermSymbol;
  tenorDays: number;
  value: number | null;
}

export interface VixTermStructureSummary {
  regime: VixTermRegime;
  frontSymbol: "^VIX";
  backSymbol: "^VIX3M";
  frontValue: number | null;
  backValue: number | null;
  spread: number | null;
  slopePct: number | null;
  points: VixTermStructurePoint[];
}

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
  termStructure?: VixTermStructureSummary | undefined;
}

type ScreenerClient = {
  screener: (query: unknown, options?: Record<string, unknown>) => Promise<unknown>;
};

const VIX_TERM_TENORS: ReadonlyArray<{ symbol: VixTermSymbol; tenorDays: number }> = [
  { symbol: "^VIX9D", tenorDays: 9 },
  { symbol: "^VIX", tenorDays: 30 },
  { symbol: "^VIX3M", tenorDays: 90 },
  { symbol: "^VIX6M", tenorDays: 180 },
  { symbol: "^VIX1Y", tenorDays: 365 },
];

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

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function computeVixTermStructure(rows: Array<Record<string, unknown>>): VixTermStructureSummary {
  const priceBySymbol = new Map<string, number>();
  for (const row of rows) {
    const symbol = typeof row.symbol === "string" ? row.symbol : null;
    const price = finite(row.price);
    if (symbol && price !== null) {
      priceBySymbol.set(symbol, price);
    }
  }
  const points: VixTermStructurePoint[] = VIX_TERM_TENORS.map(({ symbol, tenorDays }) => ({
    symbol,
    tenorDays,
    value: priceBySymbol.get(symbol) ?? null,
  }));
  const frontValue = priceBySymbol.get("^VIX") ?? null;
  const backValue = priceBySymbol.get("^VIX3M") ?? null;

  if (frontValue === null || backValue === null || frontValue <= 0 || backValue <= 0) {
    return {
      regime: "unknown",
      frontSymbol: "^VIX",
      backSymbol: "^VIX3M",
      frontValue,
      backValue,
      spread: null,
      slopePct: null,
      points,
    };
  }

  const spread = round4(backValue - frontValue);
  const slopePct = round4((spread / frontValue) * 100);
  let regime: VixTermRegime;
  if (Math.abs(slopePct) < 1.0) {
    regime = "flat";
  } else if (spread > 0) {
    regime = "contango";
  } else {
    regime = "backwardation";
  }

  return {
    regime,
    frontSymbol: "^VIX",
    backSymbol: "^VIX3M",
    frontValue,
    backValue,
    spread,
    slopePct,
    points,
  };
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
  if (!requested.length && options.preset && Object.hasOwn(MARKET_PRESETS, options.preset)) {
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
      guidance: `请提供用户指定的 symbols，或使用 ${MARKET_PRESET_NAMES.join("、")}。`,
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
  const baseResult: MarketViewResult = {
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
  if (view === "preset" && options.preset === "vix_term_structure") {
    baseResult.termStructure = computeVixTermStructure(rows);
  }
  return baseResult;
}

const BLS_SOURCE_URL = "https://api.bls.gov/publicAPI/v2/timeseries/data/";
const TREASURY_SOURCE_URL =
  "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve";
const FRED_CSV_BASE_URL = "https://fred.stlouisfed.org/graph/fredgraph.csv";
const FRED_TIMEOUT_MS = 15_000;
const MAX_FRED_CSV_BYTES = 10 * 1024 * 1024;
const MAX_FRED_LIMIT = 1_000;

export type MacroUnit = "index" | "percent" | "billions_chained_2017_usd" | "thousands" | "count";

export interface MacroSeriesMeta {
  source: MacroSource;
  frequency: MacroFrequency;
  unit: MacroUnit;
  defaultLimit: number;
  title: string;
  sourceUrl: string;
}

const BLS_SERIES = {
  CUSR0000SA0: {
    source: "BLS",
    frequency: "monthly",
    unit: "index",
    defaultLimit: 36,
    title: "CPI-U all items, U.S. city average",
    sourceUrl: BLS_SOURCE_URL,
  },
  LNS14000000: {
    source: "BLS",
    frequency: "monthly",
    unit: "percent",
    defaultLimit: 36,
    title: "Civilian unemployment rate",
    sourceUrl: BLS_SOURCE_URL,
  },
} as const satisfies Record<string, MacroSeriesMeta>;

const TREASURY_SERIES = {
  DGS1: {
    source: "Treasury",
    frequency: "daily",
    unit: "percent",
    defaultLimit: 30,
    title: "1-year Treasury par yield",
    sourceUrl: TREASURY_SOURCE_URL,
  },
  DGS2: {
    source: "Treasury",
    frequency: "daily",
    unit: "percent",
    defaultLimit: 30,
    title: "2-year Treasury par yield",
    sourceUrl: TREASURY_SOURCE_URL,
  },
  DGS3: {
    source: "Treasury",
    frequency: "daily",
    unit: "percent",
    defaultLimit: 30,
    title: "3-year Treasury par yield",
    sourceUrl: TREASURY_SOURCE_URL,
  },
  DGS5: {
    source: "Treasury",
    frequency: "daily",
    unit: "percent",
    defaultLimit: 30,
    title: "5-year Treasury par yield",
    sourceUrl: TREASURY_SOURCE_URL,
  },
  DGS7: {
    source: "Treasury",
    frequency: "daily",
    unit: "percent",
    defaultLimit: 30,
    title: "7-year Treasury par yield",
    sourceUrl: TREASURY_SOURCE_URL,
  },
  DGS10: {
    source: "Treasury",
    frequency: "daily",
    unit: "percent",
    defaultLimit: 30,
    title: "10-year Treasury par yield",
    sourceUrl: TREASURY_SOURCE_URL,
  },
  DGS20: {
    source: "Treasury",
    frequency: "daily",
    unit: "percent",
    defaultLimit: 30,
    title: "20-year Treasury par yield",
    sourceUrl: TREASURY_SOURCE_URL,
  },
  DGS30: {
    source: "Treasury",
    frequency: "daily",
    unit: "percent",
    defaultLimit: 30,
    title: "30-year Treasury par yield",
    sourceUrl: TREASURY_SOURCE_URL,
  },
} as const satisfies Record<string, MacroSeriesMeta>;

export const FRED_SERIES = {
  GDPC1: {
    source: "FRED",
    frequency: "quarterly",
    unit: "billions_chained_2017_usd",
    defaultLimit: 20,
    title: "Real Gross Domestic Product",
    sourceUrl: `${FRED_CSV_BASE_URL}?id=GDPC1`,
  },
  PAYEMS: {
    source: "FRED",
    frequency: "monthly",
    unit: "thousands",
    defaultLimit: 36,
    title: "All Employees, Total Nonfarm",
    sourceUrl: `${FRED_CSV_BASE_URL}?id=PAYEMS`,
  },
  ICSA: {
    source: "FRED",
    frequency: "weekly",
    unit: "count",
    defaultLimit: 52,
    title: "Initial Claims",
    sourceUrl: `${FRED_CSV_BASE_URL}?id=ICSA`,
  },
  PCEPILFE: {
    source: "FRED",
    frequency: "monthly",
    unit: "index",
    defaultLimit: 36,
    title: "Core PCE Price Index (Ex Food & Energy)",
    sourceUrl: `${FRED_CSV_BASE_URL}?id=PCEPILFE`,
  },
  CPILFESL: {
    source: "FRED",
    frequency: "monthly",
    unit: "index",
    defaultLimit: 36,
    title: "Core CPI-U (All Items Less Food & Energy)",
    sourceUrl: `${FRED_CSV_BASE_URL}?id=CPILFESL`,
  },
  T10YIE: {
    source: "FRED",
    frequency: "daily",
    unit: "percent",
    defaultLimit: 60,
    title: "10-Year Breakeven Inflation Rate",
    sourceUrl: `${FRED_CSV_BASE_URL}?id=T10YIE`,
  },
  T5YIE: {
    source: "FRED",
    frequency: "daily",
    unit: "percent",
    defaultLimit: 60,
    title: "5-Year Breakeven Inflation Rate",
    sourceUrl: `${FRED_CSV_BASE_URL}?id=T5YIE`,
  },
  DFF: {
    source: "FRED",
    frequency: "daily",
    unit: "percent",
    defaultLimit: 60,
    title: "Federal Funds Effective Rate",
    sourceUrl: `${FRED_CSV_BASE_URL}?id=DFF`,
  },
  SOFR: {
    source: "FRED",
    frequency: "daily",
    unit: "percent",
    defaultLimit: 60,
    title: "Secured Overnight Financing Rate",
    sourceUrl: `${FRED_CSV_BASE_URL}?id=SOFR`,
  },
  T10Y2Y: {
    source: "FRED",
    frequency: "daily",
    unit: "percent",
    defaultLimit: 60,
    title: "10-Year Minus 2-Year Treasury Spread",
    sourceUrl: `${FRED_CSV_BASE_URL}?id=T10Y2Y`,
  },
  BAMLH0A0HYM2: {
    source: "FRED",
    frequency: "daily",
    unit: "percent",
    defaultLimit: 60,
    title: "ICE BofA US High Yield OAS",
    sourceUrl: `${FRED_CSV_BASE_URL}?id=BAMLH0A0HYM2`,
  },
  BAMLC0A0CM: {
    source: "FRED",
    frequency: "daily",
    unit: "percent",
    defaultLimit: 60,
    title: "ICE BofA US Corporate IG OAS",
    sourceUrl: `${FRED_CSV_BASE_URL}?id=BAMLC0A0CM`,
  },
  VIXCLS: {
    source: "FRED",
    frequency: "daily",
    unit: "index",
    defaultLimit: 60,
    title: "CBOE Volatility Index (VIX)",
    sourceUrl: `${FRED_CSV_BASE_URL}?id=VIXCLS`,
  },
} as const satisfies Record<string, MacroSeriesMeta>;

export type FredSeriesId = keyof typeof FRED_SERIES;

export const FRED_SERIES_IDS = Object.keys(FRED_SERIES) as [FredSeriesId, ...FredSeriesId[]];

export const MACRO_SERIES_META = {
  ...BLS_SERIES,
  ...TREASURY_SERIES,
  ...FRED_SERIES,
} as const satisfies Record<string, MacroSeriesMeta>;

export type KnownMacroSeriesId = keyof typeof MACRO_SERIES_META;

export const ALL_MACRO_SERIES_IDS = Object.keys(MACRO_SERIES_META) as [
  KnownMacroSeriesId,
  ...KnownMacroSeriesId[],
];

export function isFredSeriesId(value: string): value is FredSeriesId {
  return Object.hasOwn(FRED_SERIES, value);
}

export function fredSeriesSourceUrl(seriesId: FredSeriesId): string {
  return FRED_SERIES[seriesId].sourceUrl;
}

export type MacroSeriesId = KnownMacroSeriesId | string;

export interface MacroSeriesOptions {
  seriesId: MacroSeriesId;
  startYear?: number | undefined;
  endYear?: number | undefined;
  limit?: number | undefined;
  fetchImpl?: typeof fetch | undefined;
  signal?: AbortSignal | undefined;
  now?: (() => Date) | undefined;
  cacheDir?: string | null | undefined;
  cacheTtlMs?: number | undefined;
}

export interface MacroSeriesResult {
  seriesId: string;
  title: string;
  source: MacroSource;
  frequency: MacroFrequency;
  unit: string;
  periods: MacroPeriodObservation[];
  coverage: {
    requested: number;
    returned: number;
    missingPeriods: string[];
    releaseTimeKnown: false;
  };
  sourceUrl: string;
  asOf: string;
}

function parseDate(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error(`Invalid date ${value}`);
  return date.toISOString();
}

function isValidUtcIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function extractIsoYear(isoDate: string): number {
  return Number(isoDate.slice(0, 4));
}

function matchesYearWindow(
  isoDate: string,
  startYear: number | undefined,
  endYear: number | undefined,
): boolean {
  const year = extractIsoYear(isoDate);
  if (startYear !== undefined && year < startYear) {
    return false;
  }
  if (endYear !== undefined && year > endYear) {
    return false;
  }
  return true;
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
  if (!Object.hasOwn(BLS_SERIES, options.seriesId)) {
    throw new DataSourceError({
      source: "BLS",
      message: `不支持的 BLS series id ${options.seriesId}`,
      guidance: "使用 CUSR0000SA0 或 LNS14000000。",
    });
  }
  const meta = BLS_SERIES[options.seriesId as keyof typeof BLS_SERIES];
  const endYear = options.endYear ?? new Date(now).getUTCFullYear();
  const startYear = options.startYear ?? endYear - 3;
  const sourceUrl = BLS_SOURCE_URL;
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
      guidance: "使用 DGS1、DGS2、DGS3、DGS5、DGS7、DGS10、DGS20 或 DGS30。",
    });
  const sourceUrl = TREASURY_SOURCE_URL;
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

async function readBoundedResponseText(
  response: Response,
  maxBytes: number,
  seriesId: string,
  controller: AbortController,
): Promise<string> {
  const contentLengthHeader = response.headers?.get?.("content-length");
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      await response.body?.cancel().catch(() => {});
      throw new DataSourceError({
        source: "FRED",
        message: `FRED ${seriesId} CSV 响应体超过 ${maxBytes} 字节上限`,
        guidance: "请检查 FRED 公开 CSV 响应大小或稍后重试。",
      });
    }
  }

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => {});
            controller.abort(new Error("FRED response exceeded size limit"));
            throw new DataSourceError({
              source: "FRED",
              message: `FRED ${seriesId} CSV 响应体超过 ${maxBytes} 字节上限`,
              guidance: "请检查 FRED 公开 CSV 响应大小或稍后重试。",
            });
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder("utf-8").decode(merged);
  }

  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw new DataSourceError({
      source: "FRED",
      message: `FRED ${seriesId} CSV 响应体超过 ${maxBytes} 字节上限`,
      guidance: "请检查 FRED 公开 CSV 响应大小或稍后重试。",
    });
  }
  return text;
}

function parseFredCsv(
  rawText: string,
  seriesId: FredSeriesId,
): { fullPeriods: MacroPeriodObservation[]; missingPeriods: string[] } {
  const cleaned = rawText.startsWith("\uFEFF") ? rawText.slice(1) : rawText;
  const lines = cleaned.split(/\r?\n/);

  let headerIndex = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]?.trim();
    if (line) {
      headerIndex = i;
      break;
    }
  }
  if (headerIndex === -1) {
    throw new DataSourceError({
      source: "FRED",
      message: `FRED ${seriesId} 返回空 CSV 内容`,
      guidance: "请稍后重试 FRED 公开 CSV 源。",
    });
  }

  const headerLine = lines[headerIndex]?.trim() ?? "";
  const headerCols = headerLine.split(",").map((col) => col.trim());
  const col0 = headerCols[0]?.toLowerCase() ?? "";
  const col1 = headerCols[1]?.toLowerCase() ?? "";
  if (
    headerCols.length !== 2 ||
    (col0 !== "observation_date" && col0 !== "date") ||
    col1 !== seriesId.toLowerCase()
  ) {
    throw new DataSourceError({
      source: "FRED",
      message: `FRED ${seriesId} 返回了非预期 CSV 表头`,
      guidance: "请检查 FRED 公开 CSV 服务是否返回了错误页面。",
    });
  }

  const periodsByDate = new Map<string, MacroPeriodObservation>();
  const missingSet = new Set<string>();

  for (let i = headerIndex + 1; i < lines.length; i += 1) {
    const line = lines[i]?.trim();
    if (!line) {
      continue;
    }
    const cols = line.split(",");
    if (cols.length !== 2) {
      continue;
    }
    const rawDate = cols[0]?.trim() ?? "";
    const rawValue = cols[1]?.trim() ?? "";
    if (!isValidUtcIsoDate(rawDate)) {
      continue;
    }
    const lowered = rawValue.toLowerCase();
    if (
      rawValue === "" ||
      rawValue === "." ||
      lowered === "nan" ||
      lowered === "infinity" ||
      lowered === "-infinity" ||
      lowered === "+infinity"
    ) {
      missingSet.add(rawDate);
      periodsByDate.delete(rawDate);
      continue;
    }
    const numeric = Number(rawValue);
    if (!Number.isFinite(numeric)) {
      missingSet.add(rawDate);
      periodsByDate.delete(rawDate);
      continue;
    }
    missingSet.delete(rawDate);
    periodsByDate.set(rawDate, {
      period: rawDate,
      date: rawDate,
      value: numeric,
      observationAt: `${rawDate}T00:00:00.000Z`,
      releaseAt: null,
    });
  }

  const fullPeriods = [...periodsByDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  const missingPeriods = [...missingSet].sort((a, b) => a.localeCompare(b));

  if (!fullPeriods.length) {
    throw new DataSourceError({
      source: "FRED",
      message: `FRED ${seriesId} 无有效数值观测`,
      guidance: "请检查 FRED 序列或稍后重试。",
    });
  }

  return { fullPeriods, missingPeriods };
}

function sliceFredSeries(
  seriesId: FredSeriesId,
  meta: MacroSeriesMeta,
  fullPeriods: MacroPeriodObservation[],
  missingPeriods: string[],
  asOf: string,
  options: MacroSeriesOptions,
): MacroSeriesResult {
  const rawLimit =
    typeof options.limit === "number" && Number.isFinite(options.limit)
      ? options.limit
      : meta.defaultLimit;
  const requestedLimit = Math.min(MAX_FRED_LIMIT, Math.max(1, Math.trunc(rawLimit)));
  const yearFilteredPeriods = fullPeriods.filter((row) =>
    matchesYearWindow(row.date, options.startYear, options.endYear),
  );
  const selectedPeriods = yearFilteredPeriods.slice(-requestedLimit);
  if (!selectedPeriods.length) {
    throw new DataSourceError({
      source: "FRED",
      message: `FRED ${seriesId} 在指定年份范围内无有效观测`,
      guidance: "请调整 startYear/endYear 或 limit 参数后重试。",
    });
  }
  const windowStartDate = selectedPeriods[0]?.date ?? "";
  const croppedMissingPeriods = missingPeriods.filter(
    (date) =>
      matchesYearWindow(date, options.startYear, options.endYear) && date >= windowStartDate,
  );
  return {
    seriesId,
    title: meta.title,
    source: "FRED",
    frequency: meta.frequency,
    unit: meta.unit,
    periods: selectedPeriods,
    coverage: {
      requested: requestedLimit,
      returned: selectedPeriods.length,
      missingPeriods: croppedMissingPeriods,
      releaseTimeKnown: false,
    },
    sourceUrl: meta.sourceUrl,
    asOf,
  };
}

async function fetchFred(
  seriesId: FredSeriesId,
  options: MacroSeriesOptions,
  fetchImpl: typeof fetch,
  nowDate: Date,
): Promise<MacroSeriesResult> {
  const meta = FRED_SERIES[seriesId];
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();

  const cached = await readMacroCache(seriesId, {
    cacheDir: options.cacheDir,
    cacheTtlMs: options.cacheTtlMs,
    nowMs,
  });
  if (cached && cached.source === "FRED") {
    return sliceFredSeries(
      seriesId,
      meta,
      cached.fullPeriods,
      cached.missingPeriods,
      cached.asOf,
      options,
    );
  }

  const controller = new AbortController();
  const onExternalAbort = () => {
    controller.abort(options.signal?.reason);
  };
  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort(options.signal.reason);
    } else {
      options.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    controller.abort(new Error(`FRED ${seriesId} request timed out after ${FRED_TIMEOUT_MS}ms`));
  }, FRED_TIMEOUT_MS);

  let rawCsv: string;
  try {
    let response: Response;
    try {
      response = await fetchImpl(meta.sourceUrl, {
        method: "GET",
        redirect: "error",
        signal: controller.signal,
      });
    } catch (error) {
      if (error instanceof DataSourceError) {
        throw error;
      }
      throw new DataSourceError({
        source: "FRED",
        message: `FRED ${seriesId} 请求失败`,
        guidance: "请检查网络可达性、超时或重定向限制后重试。",
        cause: error,
      });
    }
    if (!response.ok) {
      throw new DataSourceError({
        source: "FRED",
        status: response.status,
        message: `FRED ${seriesId} HTTP ${response.status}`,
        guidance: "请稍后重试 FRED 公开 CSV 源。",
      });
    }
    rawCsv = await readBoundedResponseText(response, MAX_FRED_CSV_BYTES, seriesId, controller);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onExternalAbort);
  }

  const { fullPeriods, missingPeriods } = parseFredCsv(rawCsv, seriesId);

  await writeMacroCache(
    {
      version: 1,
      seriesId,
      title: meta.title,
      source: "FRED",
      frequency: meta.frequency,
      unit: meta.unit,
      sourceUrl: meta.sourceUrl,
      fetchedAtMs: nowMs,
      asOf: nowIso,
      fullPeriods,
      missingPeriods,
    },
    { cacheDir: options.cacheDir },
  );

  return sliceFredSeries(seriesId, meta, fullPeriods, missingPeriods, nowIso, options);
}

export async function fetchMacroSeries(options: MacroSeriesOptions): Promise<MacroSeriesResult> {
  const nowDate = (options.now ?? (() => new Date()))();
  const nowIso = nowDate.toISOString();
  const fetchImpl = options.fetchImpl ?? fetch;

  if (Object.hasOwn(BLS_SERIES, options.seriesId)) {
    return fetchBls(options, fetchImpl, nowIso);
  }
  if (isFredSeriesId(options.seriesId)) {
    return fetchFred(options.seriesId, options, fetchImpl, nowDate);
  }
  if (treasuryColumn(options.seriesId)) {
    return fetchTreasury(options, fetchImpl, nowIso);
  }
  throw new DataSourceError({
    source: "macro",
    message: `不支持的宏观序列 ${options.seriesId}`,
    guidance: `请使用白名单宏观序列：${ALL_MACRO_SERIES_IDS.join(", ")}。`,
  });
}

import {
  type EvidenceRecord,
  type ReportBundle,
  type WorkbenchEvent,
  marketSearchQuerySchema,
  marketSymbolSchema,
} from "@anchor/shared";
import { EASTMONEY_SEARCH_SOURCE_URL } from "../mcp/providers/cn-hk-providers.js";
import {
  EASTMONEY_FUND_FLOW_SOURCE,
  MAX_FUND_FLOW_DAYS,
} from "../mcp/providers/eastmoney-fund-flow.js";
import {
  ANNOUNCEMENT_CATEGORIES,
  EASTMONEY_ANNOUNCEMENTS_SOURCE,
  EASTMONEY_FUNDAMENTALS_SOURCE,
  MAX_ANNOUNCEMENTS_LIMIT,
  MAX_ANNOUNCEMENTS_PAGE,
  MAX_FORECAST_ITEMS,
  MAX_FUNDAMENTALS_PERIODS,
  MIN_ANNOUNCEMENTS_LIMIT,
  MIN_ANNOUNCEMENTS_PAGE,
  MIN_FUNDAMENTALS_PERIODS,
} from "../mcp/providers/eastmoney-fundamentals.js";
import {
  FRED_SERIES,
  MACRO_SERIES_META,
  MARKET_PRESET_NAMES,
  isFredSeriesId,
} from "../mcp/providers/market-macro.js";
import {
  SEC_ALLOWED_METRIC_KEYS,
  SEC_COMPANY_FACTS_URL_PREFIX,
  SEC_PERIOD_TYPES,
  SEC_STATEMENT_TYPES,
} from "../mcp/providers/sec-edgar.js";
import { projectYahooComps } from "../mcp/providers/yahoo-comps.js";
import { projectYahooResearch } from "../mcp/providers/yahoo-research.js";
import { projectYahooSummary } from "../mcp/providers/yahoo-summary.js";
import { frozenMarketSnapshots } from "./market-snapshot.js";
import { rsiObservations, validatedOverview } from "./research-overview.js";

const isDate = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};
const sourceView = (value: unknown) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  return {
    unit: typeof item.unit === "string" ? item.unit : null,
    end: typeof item.end === "string" ? item.end : null,
    value: typeof item.value === "number" ? item.value : null,
  };
};

const quoteDataFields: readonly string[] = [
  "price",
  "changePercent",
  "marketCap",
  "currency",
  "asOf",
  "trailingPE",
  "fiftyTwoWeekLow",
  "fiftyTwoWeekHigh",
];

const priceHistoryDataFields: readonly string[] = [
  "currency",
  "dates",
  "closes",
  "opens",
  "highs",
  "lows",
  "volumes",
  "asOf",
  "priceBasis",
  "adjusted",
  "status",
  "interval",
  "perYear",
  "marketDate",
  "coverage",
  "missingAdjustedDates",
  "missingObservationDates",
  "possibleGapDates",
  "excludedDates",
];

const dataFields: Record<string, readonly string[]> = {
  "yahoo:quote": quoteDataFields,
  "tencent:quote": quoteDataFields,
  "eastmoney:quote": quoteDataFields,
  "okx:quote": quoteDataFields,
  "binance:quote": quoteDataFields,
  "yahoo:price_history": priceHistoryDataFields,
  "tencent:price_history": priceHistoryDataFields,
  "eastmoney:price_history": priceHistoryDataFields,
  "sina:price_history": priceHistoryDataFields,
  "okx:price_history": priceHistoryDataFields,
  "binance:price_history": priceHistoryDataFields,
  "yahoo:markets": [
    "view",
    "sampleScope",
    "observedAt",
    "rows",
    "coverage",
    "sourceUrl",
    "asOf",
    "symbol",
    "shortName",
    "price",
    "currency",
    "changePercent",
    "marketCap",
  ],
  "polymarket:prediction_markets": [
    "query",
    "observedAt",
    "markets",
    "coverage",
    "sourceUrl",
    "publicLinks",
    "id",
    "title",
    "question",
    "endDate",
    "outcomes",
    "outcome",
    "price",
    "probability",
  ],
  "macro:series": [
    "seriesId",
    "title",
    "source",
    "frequency",
    "unit",
    "periods",
    "coverage",
    "sourceUrl",
    "asOf",
    "period",
    "date",
    "value",
    "observationAt",
    "releaseAt",
  ],
  "longport:quote": [
    "last_done",
    "prev_close",
    "open",
    "high",
    "low",
    "volume",
    "turnover",
    "timestamp",
  ],
  "longport:financial_report_latest": [
    "indicators",
    "indicator_name",
    "name",
    "code",
    "indicator_value",
    "yoy",
    "currency",
    "unit",
    "report_date",
    "fiscal_year",
    "period",
    "period_type",
    "statement_type",
  ],
  "longport:financial_report": [
    "indicators",
    "indicator_name",
    "name",
    "code",
    "indicator_value",
    "yoy",
    "currency",
    "unit",
    "report_date",
    "fiscal_year",
    "period",
    "period_type",
    "statement_type",
  ],
};
const computeFields = [
  "value",
  "count",
  "returns",
  "inputEvidenceIds",
  "priceInputs",
  "alignedPriceInputs",
  "alignmentDroppedDates",
  "evidenceId",
  "priceBasis",
  "currency",
  "interval",
  "perYear",
  "lastBarStatus",
  "observationCount",
  "possibleGapDates",
  "from",
  "to",
  "date",
  "last_close",
  "total_return_pct",
  "annualized_return_pct",
  "volatility_pct",
  "volatility_20d_pct",
  "max_drawdown",
  "depth_pct",
  "peak",
  "trough",
  "var_95_1d_pct",
  "shortfall_95_1d_pct",
  "sharpe",
  "correlation",
  "labels",
  "matrix",
  "wacc_pct",
  "cost_of_equity_pct",
  "after_tax_cost_of_debt_pct",
  "equity_weight",
  "debt_weight",
  "enterprise_value",
  "equity_value",
  "per_share",
  "terminal_value",
  "terminal_share_pct",
  "present_value_of_flows",
  "present_value_of_terminal",
  "vs_market_cap_pct",
  "flows",
  "grid",
  "discount_pcts",
  "growth_pcts",
  "equity_values",
  "year",
  "flow",
  "periodEnd",
  "unit",
  "in_unit",
  "eligible",
  "not_eligible",
  "ranked",
  "other_units",
  "read",
  "with_value",
  "without_value",
  "derived",
  "off_calendar",
  "usual_end",
  "first_end",
  "last_end",
  "discount_factor",
  "present_value",
  "discount_pct",
  "terminal_growth_pct",
  "net_debt",
  "shares",
  "market_cap",
  "mid_year",
  "base",
  "stages",
  "years",
  "growth_pct",
];
const numericString = /^-?\d{1,22}(?:\.\d{1,16})?%?$/;
const dateString = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/;
const units = /^(?:USD|USDT|HKD|CNY|EUR|JPY|GBP|SGD|CAD|AUD|shares|USD\/shares|pure)$/;
const dateFields = new Set([
  "asOf",
  "dates",
  "start",
  "end",
  "filed",
  "timestamp",
  "date",
  "from",
  "to",
  "peak",
  "trough",
  "missingAdjustedDates",
  "missingObservationDates",
  "possibleGapDates",
  "excludedDates",
  "marketDate",
  "endDate",
  "report_date",
]);

function project(value: unknown, fields: readonly string[], depth = 0, field = ""): unknown {
  if (depth > 5) return undefined;
  if (field === "alignmentDroppedDates") return typeof value === "boolean" ? value : undefined;
  if (field === "mid_year") return typeof value === "boolean" ? value : undefined;
  if (field === "priceBasis")
    return typeof value === "string" &&
      ["provider_close", "unadjusted", "split_dividend_adjusted", "unknown"].includes(value)
      ? value
      : undefined;
  if (field === "interval")
    return typeof value === "string" && ["1d", "5d", "1wk", "1mo", "3mo"].includes(value)
      ? value
      : undefined;
  if (field === "lastBarStatus" || (field === "status" && !Array.isArray(value)))
    return typeof value === "string" &&
      ["final", "provisional", "incomplete", "unknown"].includes(value)
      ? value
      : undefined;
  if (field === "evidenceId")
    return typeof value === "string" && /^ev_[0-9a-f]{8}$/.test(value) ? value : undefined;
  if (field === "ticker")
    return typeof value === "string" && /^[A-Z][A-Z0-9.\-]{0,15}$/.test(value) ? value : undefined;
  if (field === "symbol")
    return typeof value === "string" && /^[A-Z0-9^=._\-]{1,20}$/.test(value) ? value : undefined;
  if (field === "view")
    return typeof value === "string" && ["symbols", "preset", "screener"].includes(value)
      ? value
      : undefined;
  if (field === "sourceUrl" || field === "publicLinks") {
    if (Array.isArray(value)) {
      return value
        .slice(0, 20)
        .map((item) => publicUrl(typeof item === "string" ? item : null))
        .filter((item): item is string => item !== null);
    }
    return publicUrl(typeof value === "string" ? value : null) ?? undefined;
  }
  if (field === "cik")
    return typeof value === "string" && /^\d{10}$/.test(value) ? value : undefined;
  if (field === "fy")
    return typeof value === "number" && Number.isInteger(value) && value >= 1900 && value <= 9999
      ? value
      : undefined;
  if (field === "fp")
    return typeof value === "string" && /^(?:FY|Q[1-4]|H[12]|M[1-9]|M1[0-2])$/.test(value)
      ? value
      : undefined;
  if (field === "indicator_name" || field === "name")
    return typeof value === "string" &&
      value.trim().length > 0 &&
      value.length <= 120 &&
      !/[<>]/.test(value)
      ? value.trim()
      : undefined;
  if (field === "code")
    return typeof value === "string" && /^[A-Za-z0-9_.\-]{1,64}$/.test(value) ? value : undefined;
  if (field === "period")
    return typeof value === "string" &&
      /^(?:FY|Q[1-4]|H[12]|M[1-9]|M1[0-2]|TTM|YTD|\d{4}(?:Q[1-4]|H[12]|FY)?)$/i.test(value)
      ? value
      : undefined;
  if (field === "period_type")
    return typeof value === "string" &&
      ["annual", "quarterly", "interim", "ttm", "ytd", "half_year"].includes(value.toLowerCase())
      ? value
      : undefined;
  if (field === "statement_type")
    return typeof value === "string" &&
      ["income_statement", "balance_sheet", "cash_flow", "key_metrics", "all"].includes(
        value.toLowerCase(),
      )
      ? value
      : undefined;
  if (field === "currency" || field === "unit")
    return typeof value === "string" && units.test(value) ? value : undefined;
  if (field === "inputEvidenceIds")
    return Array.isArray(value)
      ? value
          .slice(0, 100)
          .filter((item) => typeof item === "string" && /^ev_[0-9a-f]{8}$/.test(item))
      : undefined;
  if (Array.isArray(value))
    return value.slice(0, 30).map((item) => project(item, fields, depth + 1, field) ?? null);
  if (dateFields.has(field))
    return typeof value === "string" && value.length <= 40 && dateString.test(value)
      ? value
      : undefined;
  if (field && typeof value === "number" && Number.isFinite(value)) return value;
  if (field && typeof value === "string" && numericString.test(value)) return value;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      fields.flatMap((key) => {
        const item = Object.hasOwn(record, key)
          ? project(record[key], fields, depth + 1, key)
          : undefined;
        return item === undefined ? [] : [[key, item]];
      }),
    );
  }
  return undefined;
}

function boundedPredictionMarketText(value: unknown, maxLength: number): string | undefined {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength
    ? value
    : undefined;
}

function predictionMarketDate(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 40 || !dateString.test(value)) return undefined;
  return Number.isFinite(Date.parse(value)) ? value : undefined;
}

function predictionMarketProbability(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1
    ? value
    : undefined;
}

function predictionMarketView(rawPayload: unknown): unknown {
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) return null;
  const raw = rawPayload as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  const query = boundedPredictionMarketText(raw.query, 100);
  const observedAt = predictionMarketDate(raw.observedAt);
  const sourceUrl = publicUrl(typeof raw.sourceUrl === "string" ? raw.sourceUrl : null);
  if (query !== undefined) result.query = query;
  if (observedAt !== undefined) result.observedAt = observedAt;
  if (sourceUrl !== null) result.sourceUrl = sourceUrl;
  if (Array.isArray(raw.publicLinks)) {
    result.publicLinks = raw.publicLinks
      .slice(0, 20)
      .map((item) => publicUrl(typeof item === "string" ? item : null))
      .filter((item): item is string => item !== null);
  }

  if (Array.isArray(raw.markets)) {
    result.markets = raw.markets.slice(0, 20).flatMap((value) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return [];
      const market = value as Record<string, unknown>;
      const id = boundedPredictionMarketText(market.id, 256);
      const title = boundedPredictionMarketText(market.title, 2000);
      const question = boundedPredictionMarketText(market.question, 2000);
      const endDate = predictionMarketDate(market.endDate);
      if (!id || !title || !question || !endDate) return [];
      const projected: Record<string, unknown> = { id, title, question, endDate };
      const marketObservedAt = predictionMarketDate(market.observedAt);
      const marketSourceUrl = publicUrl(
        typeof market.sourceUrl === "string" ? market.sourceUrl : null,
      );
      if (marketObservedAt !== undefined) projected.observedAt = marketObservedAt;
      if (marketSourceUrl !== null) projected.sourceUrl = marketSourceUrl;
      if (Array.isArray(market.publicLinks)) {
        projected.publicLinks = market.publicLinks
          .slice(0, 20)
          .map((item) => publicUrl(typeof item === "string" ? item : null))
          .filter((item): item is string => item !== null);
      }
      if (Array.isArray(market.outcomes)) {
        projected.outcomes = market.outcomes.slice(0, 20).flatMap((outcomeValue) => {
          if (!outcomeValue || typeof outcomeValue !== "object" || Array.isArray(outcomeValue))
            return [];
          const outcome = outcomeValue as Record<string, unknown>;
          const name = boundedPredictionMarketText(outcome.outcome, 200);
          const price = predictionMarketProbability(outcome.price);
          const probability = predictionMarketProbability(outcome.probability);
          return name !== undefined && price !== undefined && probability !== undefined
            ? [{ outcome: name, price, probability }]
            : [];
        });
      }
      return [projected];
    });
  }

  if (raw.coverage && typeof raw.coverage === "object" && !Array.isArray(raw.coverage)) {
    const coverage = raw.coverage as Record<string, unknown>;
    const projectedCoverage: Record<string, unknown> = {};
    for (const field of ["requested", "returned", "dropped"]) {
      const value = coverage[field];
      if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
        projectedCoverage[field] = value;
      }
    }
    if (Array.isArray(coverage.gaps)) {
      projectedCoverage.gaps = coverage.gaps.slice(0, 20).flatMap((gapValue) => {
        if (!gapValue || typeof gapValue !== "object" || Array.isArray(gapValue)) return [];
        const gap = gapValue as Record<string, unknown>;
        const reason = boundedPredictionMarketText(gap.reason, 120);
        const count = gap.count;
        return reason !== undefined &&
          typeof count === "number" &&
          Number.isInteger(count) &&
          count >= 0
          ? [{ reason, count }]
          : [];
      });
    }
    if (coverage.page && typeof coverage.page === "object" && !Array.isArray(coverage.page)) {
      const page = coverage.page as Record<string, unknown>;
      const projectedPage: Record<string, unknown> = {};
      for (const field of ["offset", "limit", "returned"]) {
        const value = page[field];
        if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
          projectedPage[field] = value;
        }
      }
      if (page.nextOffset === null) projectedPage.nextOffset = null;
      else if (
        typeof page.nextOffset === "number" &&
        Number.isInteger(page.nextOffset) &&
        page.nextOffset >= 0
      )
        projectedPage.nextOffset = page.nextOffset;
      if (typeof page.hasMore === "boolean") projectedPage.hasMore = page.hasMore;
      projectedCoverage.page = projectedPage;
    }
    result.coverage = projectedCoverage;
  }
  return result;
}

const macroSourceUrls = new Set([
  "https://api.bls.gov/publicAPI/v2/timeseries/data/",
  "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve",
]);
const macroTimestampPattern =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const YAHOO_MARKETS_SOURCE_URL = "https://finance.yahoo.com/markets/";
const MARKET_SYMBOL_PATTERN = /^[A-Z0-9^=._-]{1,20}$/;
const MARKET_CURRENCY_PATTERN = /^[A-Z]{3}$/;
const MARKET_SCREENER_KIND_PATTERN = /^yahoo_screener:[a-z0-9_-]{1,40}$/i;
const MARKET_PRESET_SET = new Set<string>(MARKET_PRESET_NAMES);
const VIX_TERM_REGIMES = new Set(["contango", "backwardation", "flat", "unknown"]);
const VIX_TERM_TENOR_BY_SYMBOL: Readonly<Record<string, number>> = {
  "^VIX9D": 9,
  "^VIX": 30,
  "^VIX3M": 90,
  "^VIX6M": 180,
  "^VIX1Y": 365,
};

function macroTimestamp(value: unknown): string | null {
  return typeof value === "string" &&
    macroTimestampPattern.test(value) &&
    Number.isFinite(Date.parse(value))
    ? value
    : null;
}

function macroSourceUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash)
      return null;
    if (macroSourceUrls.has(url.href)) return url.href;
    if (
      url.hostname === "fred.stlouisfed.org" &&
      url.pathname === "/graph/fredgraph.csv" &&
      url.searchParams.size === 1
    ) {
      const id = url.searchParams.get("id");
      if (id !== null && isFredSeriesId(id) && url.href === FRED_SERIES[id].sourceUrl) {
        return url.href;
      }
    }
    return null;
  } catch {
    return null;
  }
}

function finiteOrNull(value: unknown): number | null | undefined {
  if (value === null) return null;
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function vixTermStructureView(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (
    typeof raw.regime !== "string" ||
    !VIX_TERM_REGIMES.has(raw.regime) ||
    raw.frontSymbol !== "^VIX" ||
    raw.backSymbol !== "^VIX3M" ||
    !Array.isArray(raw.points)
  ) {
    return null;
  }
  const frontValue = finiteOrNull(raw.frontValue);
  const backValue = finiteOrNull(raw.backValue);
  const spread = finiteOrNull(raw.spread);
  const slopePct = finiteOrNull(raw.slopePct);
  if (
    frontValue === undefined ||
    backValue === undefined ||
    spread === undefined ||
    slopePct === undefined
  ) {
    return null;
  }

  const points: Array<{ symbol: string; tenorDays: number; value: number | null }> = [];
  for (const item of raw.points.slice(0, 5)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const point = item as Record<string, unknown>;
    const symbol = typeof point.symbol === "string" ? point.symbol : null;
    const expectedTenor =
      symbol !== null && Object.hasOwn(VIX_TERM_TENOR_BY_SYMBOL, symbol)
        ? VIX_TERM_TENOR_BY_SYMBOL[symbol]
        : undefined;
    const pointValue = finiteOrNull(point.value);
    if (
      symbol === null ||
      expectedTenor === undefined ||
      point.tenorDays !== expectedTenor ||
      pointValue === undefined
    ) {
      return null;
    }
    points.push({ symbol, tenorDays: expectedTenor, value: pointValue });
  }

  return {
    regime: raw.regime,
    frontSymbol: "^VIX",
    backSymbol: "^VIX3M",
    frontValue,
    backValue,
    spread,
    slopePct,
    points,
  };
}

function yahooMarketsView(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const view = raw.view;
  if (view !== "symbols" && view !== "preset" && view !== "screener") return null;

  const observedAt = macroTimestamp(raw.observedAt);
  const asOf = macroTimestamp(raw.asOf);
  const sourceUrl =
    typeof raw.sourceUrl === "string" && publicUrl(raw.sourceUrl) === YAHOO_MARKETS_SOURCE_URL
      ? YAHOO_MARKETS_SOURCE_URL
      : null;
  if (!observedAt || !asOf || !sourceUrl) return null;

  if (!raw.sampleScope || typeof raw.sampleScope !== "object" || Array.isArray(raw.sampleScope)) {
    return null;
  }
  const scope = raw.sampleScope as Record<string, unknown>;
  const kind = scope.kind;
  const validKind =
    typeof kind === "string" &&
    (kind === "user_symbols" ||
      MARKET_PRESET_SET.has(kind) ||
      MARKET_SCREENER_KIND_PATTERN.test(kind));
  if (
    !validKind ||
    !Array.isArray(scope.requested) ||
    typeof scope.returned !== "number" ||
    !Number.isInteger(scope.returned) ||
    scope.returned < 0 ||
    typeof scope.limit !== "number" ||
    !Number.isInteger(scope.limit) ||
    scope.limit < 0 ||
    scope.limit > 50
  ) {
    return null;
  }
  const requested = scope.requested
    .slice(0, 50)
    .filter((item): item is string => typeof item === "string" && MARKET_SYMBOL_PATTERN.test(item));

  if (!Array.isArray(raw.rows)) return null;
  const rows = raw.rows.slice(0, 50).flatMap((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const row = entry as Record<string, unknown>;
    const symbol =
      typeof row.symbol === "string" && MARKET_SYMBOL_PATTERN.test(row.symbol) ? row.symbol : null;
    const price = typeof row.price === "number" && Number.isFinite(row.price) ? row.price : null;
    const currency =
      typeof row.currency === "string" && MARKET_CURRENCY_PATTERN.test(row.currency)
        ? row.currency
        : null;
    const rowObservedAt = macroTimestamp(row.observedAt);
    const changePercent = row.changePercent === undefined ? null : finiteOrNull(row.changePercent);
    const marketCap = row.marketCap === undefined ? null : finiteOrNull(row.marketCap);
    if (
      symbol === null ||
      price === null ||
      currency === null ||
      rowObservedAt === null ||
      changePercent === undefined ||
      marketCap === undefined
    ) {
      return [];
    }
    return [
      {
        symbol,
        price,
        currency,
        changePercent,
        marketCap,
        observedAt: rowObservedAt,
      },
    ];
  });

  if (!raw.coverage || typeof raw.coverage !== "object" || Array.isArray(raw.coverage)) {
    return null;
  }
  const coverage = raw.coverage as Record<string, unknown>;
  if (coverage.complete !== false || !Array.isArray(coverage.missingSymbols)) return null;
  const missingSymbols = coverage.missingSymbols
    .slice(0, 50)
    .filter((item): item is string => typeof item === "string" && MARKET_SYMBOL_PATTERN.test(item));

  const projected: Record<string, unknown> = {
    view,
    sampleScope: {
      kind,
      requested,
      returned: scope.returned,
      limit: scope.limit,
    },
    observedAt,
    rows,
    coverage: {
      missingSymbols,
      complete: false,
    },
    sourceUrl,
    asOf,
  };

  if (raw.termStructure !== undefined) {
    const projectedTermStructure = vixTermStructureView(raw.termStructure);
    if (projectedTermStructure !== null) {
      projected.termStructure = projectedTermStructure;
    }
  }

  return projected;
}

function macroSeriesView(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const seriesId = raw.seriesId;
  if (typeof seriesId !== "string" || !Object.hasOwn(MACRO_SERIES_META, seriesId)) return null;
  const meta = MACRO_SERIES_META[seriesId as keyof typeof MACRO_SERIES_META];
  const source = raw.source;
  const frequency = raw.frequency;
  const unit = raw.unit;
  if (
    source !== meta.source ||
    frequency !== meta.frequency ||
    unit !== meta.unit ||
    typeof raw.title !== "string" ||
    raw.title.length === 0 ||
    raw.title.length > 160 ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: reject control characters from public titles.
    /[\u0000-\u001f\u007f]/.test(raw.title)
  )
    return null;
  const asOf = macroTimestamp(raw.asOf);
  const sourceUrl = macroSourceUrl(raw.sourceUrl);
  const coverage =
    raw.coverage && typeof raw.coverage === "object" && !Array.isArray(raw.coverage)
      ? (raw.coverage as Record<string, unknown>)
      : null;
  const requested = typeof coverage?.requested === "number" ? coverage.requested : null;
  const returned = typeof coverage?.returned === "number" ? coverage.returned : null;
  if (
    !asOf ||
    !sourceUrl ||
    sourceUrl !== meta.sourceUrl ||
    !Array.isArray(raw.periods) ||
    !coverage ||
    typeof requested !== "number" ||
    !Number.isInteger(requested) ||
    requested < 0 ||
    typeof returned !== "number" ||
    !Number.isInteger(returned) ||
    returned < 0 ||
    coverage.releaseTimeKnown !== false ||
    !Array.isArray(coverage.missingPeriods)
  )
    return null;
  const periods = raw.periods.slice(0, 366).flatMap((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const row = entry as Record<string, unknown>;
    if (
      typeof row.period !== "string" ||
      row.period.length > 20 ||
      !isDate(row.date) ||
      (typeof row.value !== "number" && row.value !== null) ||
      (typeof row.value === "number" && !Number.isFinite(row.value)) ||
      !macroTimestamp(row.observationAt)
    )
      return [];
    const releaseAt = row.releaseAt === null ? null : macroTimestamp(row.releaseAt);
    if (row.releaseAt !== null && releaseAt === null) return [];
    return [
      {
        period: row.period,
        date: row.date,
        value: row.value,
        observationAt: row.observationAt,
        releaseAt,
      },
    ];
  });
  const missingPeriods = coverage.missingPeriods
    .slice(0, 366)
    .filter(
      (period): period is string =>
        typeof period === "string" && (isDate(period) || /^\d{4}-M(?:0[1-9]|1[0-2])$/.test(period)),
    );
  return {
    seriesId,
    title: raw.title,
    source,
    frequency,
    unit,
    periods,
    coverage: { requested, returned, missingPeriods, releaseTimeKnown: false },
    sourceUrl,
    asOf,
  };
}

/** Preserve only the server-recorded evidence DCF contract; arbitrary text stays private. */
function dcfInputsView(value: unknown, ids: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const {
    cik,
    ticker,
    currency,
    start,
    end,
    actuals,
    assumptions,
    interestClassification,
    interestBasis,
  } = input;
  if (
    typeof cik !== "string" ||
    !/^\d{10}$/.test(cik) ||
    (ticker !== null && (typeof ticker !== "string" || !/^[A-Z][A-Z0-9.-]{0,15}$/.test(ticker))) ||
    typeof currency !== "string" ||
    !isDate(start) ||
    !isDate(end) ||
    start > end ||
    !Array.isArray(ids) ||
    !Array.isArray(actuals) ||
    !Array.isArray(assumptions) ||
    typeof interestClassification !== "string" ||
    !["operating", "financing", "unknown"].includes(interestClassification) ||
    typeof interestBasis !== "string" ||
    !["us_gaap_interest_paid_net", "assumption", "unknown"].includes(interestBasis)
  )
    return null;
  const scalar = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) ? value : null;
  const timestamp = (value: unknown) =>
    typeof value === "string" && dateString.test(value) && Number.isFinite(Date.parse(value))
      ? value
      : null;
  const actualNames = [
    "operatingCashFlow",
    "capex",
    "interestPaid",
    "totalDebt",
    "cash",
    "netDebt",
    "market_cap",
    "equity_value",
  ];
  const assumptionNames = [
    "tax_rate_pct",
    "interest_classification",
    "interest_paid",
    "base",
    "net_debt",
    "shares",
    "market_cap",
    "discount_pct",
    "risk_free_pct",
    "beta",
    "equity_risk_premium_pct",
    "cost_of_debt_pct",
    "equity_value",
    "debt_value",
    "terminal_growth_pct",
  ];
  const statements: Record<string, readonly string[]> = {};
  const safeActuals = actuals.slice(0, 8).flatMap((entry: unknown) => {
    if (!entry || typeof entry !== "object") return [];
    const item = entry as Record<string, unknown>;
    const { name, path, evidenceId } = item;
    if (
      typeof name !== "string" ||
      !actualNames.includes(name) ||
      typeof evidenceId !== "string" ||
      !/^ev_[0-9a-f]{8}$/.test(evidenceId) ||
      !ids.includes(evidenceId) ||
      typeof path !== "string"
    )
      return [];
    const market = name === "market_cap" || name === "equity_value";
    if (
      market
        ? path !== "marketCap"
        : !/^(periods\[[0-2]\]\.metrics\.)(operatingCashFlow|capex|interestPaid|totalDebt|cash|netDebt)$/.test(
            path,
          ) || !path.endsWith(`.${name}`)
    )
      return [];
    const sources =
      Array.isArray(item.sources) && !market
        ? item.sources
            .slice(0, 8)
            .map((fact: unknown) => sourceView(fact))
            .filter((fact) => fact !== null && fact.unit === currency && fact.end === end)
        : [];
    return [
      {
        name,
        evidenceId,
        path,
        value:
          !market &&
          (!Array.isArray(item.sources) ||
            sources.length !== item.sources.length ||
            !sources.length)
            ? null
            : scalar(item.value),
        unit: currency,
        asOf: timestamp(item.asOf),
        end: isDate(item.end) ? item.end : null,
        sources,
        usable:
          item.usable === true &&
          (market ||
            (Array.isArray(item.sources) &&
              sources.length === item.sources.length &&
              sources.length > 0)),
      },
    ];
  });
  const safeAssumptions = assumptions.slice(0, 20).flatMap((entry: unknown) => {
    if (!entry || typeof entry !== "object") return [];
    const item = entry as Record<string, unknown>;
    if (typeof item.name !== "string" || !assumptionNames.includes(item.name)) return [];
    const classification = item.name === "interest_classification";
    const amount = classification
      ? item.value === "operating" || item.value === "financing"
        ? item.value
        : null
      : scalar(item.value);
    const unit = classification
      ? "classification"
      : item.name === "shares"
        ? "shares"
        : item.name === "beta"
          ? "ratio"
          : item.name.endsWith("_pct")
            ? "percent"
            : currency;
    return [{ name: item.name, value: amount, unit, asOf: timestamp(item.asOf) }];
  });
  const numericFields = [
    "fiscalYear",
    "interestAddBack",
    "interestPaid",
    "fcff",
    "base",
    "net_debt",
    "shares",
    "market_cap",
    "discount_pct",
    "tax_rate_pct",
    "terminal_growth_pct",
  ];
  const grid =
    input.grid && typeof input.grid === "object" && !Array.isArray(input.grid)
      ? Object.fromEntries(
          ["discount_pcts", "growth_pcts"].map((key) => [
            key,
            Array.isArray((input.grid as Record<string, unknown>)[key])
              ? ((input.grid as Record<string, unknown>)[key] as unknown[]).slice(0, 15).map(scalar)
              : [],
          ]),
        )
      : null;
  const stages = Array.isArray(input.stages)
    ? project(input.stages, ["years", "growth_pct"])
    : null;
  const projectedFlows = Array.isArray(input.projectedFlows)
    ? input.projectedFlows.slice(0, 15).map(scalar)
    : null;
  const wacc =
    input.wacc && typeof input.wacc === "object"
      ? project(input.wacc, [
          "wacc_pct",
          "cost_of_equity_pct",
          "after_tax_cost_of_debt_pct",
          "equity_weight",
          "debt_weight",
        ])
      : null;
  return {
    cik,
    ticker,
    currency,
    start,
    end,
    ...Object.fromEntries(numericFields.map((key) => [key, scalar(input[key])])),
    actuals: safeActuals,
    assumptions: safeAssumptions,
    interestClassification,
    interestBasis,
    baseSource:
      typeof input.baseSource === "string" &&
      [
        "projected_flows_assumption",
        "base_assumption",
        "statement_with_interest_assumption",
        "statement",
      ].includes(input.baseSource)
        ? input.baseSource
        : null,
    netDebtSource:
      input.netDebtSource === "assumption" || input.netDebtSource === "statement"
        ? input.netDebtSource
        : null,
    mid_year: input.mid_year === true,
    grid,
    stages,
    projectedFlows,
    wacc,
  };
}

function publicUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const verifiedMacroUrl = macroSourceUrl(url);
  if (verifiedMacroUrl !== null) return verifiedMacroUrl;
  try {
    const parsed = new URL(url);
    if (
      parsed.protocol !== "https:" ||
      parsed.username ||
      parsed.password ||
      parsed.port ||
      parsed.hash
    )
      return null;
    if (
      parsed.hostname === "finance.yahoo.com" &&
      (parsed.pathname === "/lookup/" || parsed.pathname === "/markets/") &&
      !parsed.search
    )
      return parsed.href;
    if (
      parsed.hostname === "finance.yahoo.com" &&
      /^\/quote\/[A-Za-z0-9.^=-]+(?:\/history)?\/?$/.test(parsed.pathname) &&
      !parsed.search
    )
      return parsed.href;
    if (
      parsed.hostname === "gamma-api.polymarket.com" &&
      parsed.pathname === "/public-search" &&
      parsed.searchParams.size > 0 &&
      [...parsed.searchParams.keys()].every((key) =>
        ["q", "limit_per_type", "offset"].includes(key),
      )
    )
      return parsed.href;
    if (parsed.search) return null;
    if (
      parsed.hostname === "data.sec.gov" &&
      /^\/api\/xbrl\/companyfacts\/CIK\d{10}\.json$/.test(parsed.pathname)
    )
      return parsed.href;
    if (
      ["polymarket.com", "www.polymarket.com"].includes(parsed.hostname) &&
      /^\/event\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)?$/.test(parsed.pathname)
    )
      return parsed.href;
    if (parsed.pathname.includes("..")) return null;
    if (parsed.hostname === "gu.qq.com" && /^\/(?:sh|sz|hk)[a-z0-9]{4,8}$/i.test(parsed.pathname))
      return parsed.href;
    if (
      parsed.hostname === "quote.eastmoney.com" &&
      /^\/(?:center\/|(?:[a-z]{2}\d{6}|hk\/\d{5}|us\/[A-Za-z0-9._-]+)\.html)$/.test(parsed.pathname)
    )
      return parsed.href;
    if (
      parsed.hostname === "data.eastmoney.com" &&
      (/^\/zjlx\/\d{6}\.html$/.test(parsed.pathname) ||
        /^\/bbsj\/yjbb\/\d{6}\.html$/.test(parsed.pathname) ||
        /^\/notices\/stock\/(?:\d{5}|\d{6})\.html$/.test(parsed.pathname) ||
        /^\/notices\/detail\/(?:\d{5}|\d{6})\/AN[A-Za-z0-9]{10,32}\.html$/.test(parsed.pathname))
    )
      return parsed.href;
    if (
      parsed.hostname === "stock.finance.sina.com.cn" &&
      /^\/usstock\/quotes\/[A-Za-z0-9._-]+\.html$/.test(parsed.pathname)
    )
      return parsed.href;
    if (parsed.hostname === "www.okx.com" && /^\/trade-spot\/[a-z0-9-]+$/.test(parsed.pathname))
      return parsed.href;
    if (parsed.hostname === "www.binance.com" && /^\/en\/trade\/[A-Z0-9_]+$/.test(parsed.pathname))
      return parsed.href;
  } catch {
    /* no public link */
  }
  return null;
}

const FUND_FLOW_TICKER_RE = /^(?:\d{6}\.(?:SS|SZ|BJ)|\d{4,5}\.HK)$/;
const FUND_FLOW_SECID_RE = /^(?:[01]\.\d{6}|116\.\d{5})$/;
const FUND_FLOW_MIN_TIME_RE = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}):(\d{2})(?::(\d{2}))?)?$/;
const FUND_FLOW_GAP_REASONS = new Set<string | null>([null, "empty_klines", "all_rows_malformed"]);
const EASTMONEY_SEARCH_GAPS = new Set([
  "search_coverage_unknown",
  "invalid_or_missing_fields",
  "result_limit",
]);
const SAFE_MARKET_KINDS = new Set([
  "a_share",
  "hk_equity",
  "us_equity",
  "crypto",
  "index_or_other",
]);
const EASTMONEY_UNSAFE_TEXT_RE = /[<>\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;
const EASTMONEY_ART_CODE_RE = /^AN[A-Za-z0-9]{10,32}$/;
const ANNOUNCEMENT_PUBLISHED_AT_RE = /^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
const EASTMONEY_FUNDAMENTALS_GAPS = new Set([
  "reporting_currency_unverified",
  "forecast_not_supported_for_hk",
  "forecast_unavailable",
  "forecast_empty",
  "empty_result",
  "all_rows_malformed",
]);
const EASTMONEY_ANNOUNCEMENTS_GAPS = new Set([
  "full_text_unavailable",
  "empty_result",
  "all_rows_malformed",
  "category_filter_ignored_for_hk",
]);
const ANNOUNCEMENT_CATEGORY_SET = new Set<string>(ANNOUNCEMENT_CATEGORIES);
const EASTMONEY_FUNDAMENTALS_METRIC_KEYS = [
  "revenue",
  "revenueYoY",
  "netProfit",
  "netProfitYoY",
  "deductedNetProfit",
  "deductedNetProfitYoY",
  "epsBasic",
  "epsDiluted",
  "epsDeducted",
  "bvps",
  "ocfPerShare",
  "capitalReservePerShare",
  "undistributedProfitPerShare",
  "roeWeighted",
  "roeDiluted",
  "roa",
  "grossMargin",
  "netMargin",
  "debtToAssetRatio",
  "currentRatio",
  "quickRatio",
  "equityMultiplier",
  "operatingCashFlowToRevenue",
  "operatingCashFlowToNetProfit",
  "inventoryTurnoverDays",
  "receivablesTurnoverDays",
] as const;

function sanitizeEastmoneyText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(EASTMONEY_UNSAFE_TEXT_RE, "").trim();
  if (cleaned.length === 0) return null;
  return cleaned.slice(0, maxLength);
}

function isValidAnnouncementPublishedAt(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = ANNOUNCEMENT_PUBLISHED_AT_RE.exec(value);
  if (!match?.[1] || !isDate(match[1])) return false;
  const hour = Number(match[2]);
  const minute = Number(match[3]);
  const second = Number(match[4]);
  return hour <= 23 && minute <= 59 && second <= 59;
}

function parseCnHkIdentity(raw: Record<string, unknown>): {
  market: "a_share" | "hk_equity";
  ticker: string;
  securityCode: string;
} | null {
  const market = raw.market === "a_share" || raw.market === "hk_equity" ? raw.market : null;
  const ticker =
    typeof raw.ticker === "string" && FUND_FLOW_TICKER_RE.test(raw.ticker) ? raw.ticker : null;
  const securityCode = typeof raw.securityCode === "string" ? raw.securityCode : null;
  if (!market || !ticker || !securityCode) return null;

  if (market === "a_share") {
    const match = /^(\d{6})\.(?:SS|SZ|BJ)$/.exec(ticker);
    if (!match?.[1] || securityCode !== match[1]) return null;
  } else {
    const match = /^(\d{4,5})\.HK$/.exec(ticker);
    if (
      !match?.[1] ||
      !/^\d{5}$/.test(securityCode) ||
      securityCode !== match[1].padStart(5, "0")
    ) {
      return null;
    }
  }
  return { market, ticker, securityCode };
}

function finiteNumberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function eastmoneyFundamentalsView(rawPayload: unknown): Record<string, unknown> | null {
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) return null;
  const raw = rawPayload as Record<string, unknown>;
  if (raw.provider !== "eastmoney") return null;

  const identity = parseCnHkIdentity(raw);
  if (!identity) return null;
  const { market, ticker, securityCode } = identity;

  const expectedSourceUrl =
    market === "a_share"
      ? `https://data.eastmoney.com/bbsj/yjbb/${securityCode}.html`
      : `https://quote.eastmoney.com/hk/${securityCode}.html`;
  const sourceUrl =
    typeof raw.sourceUrl === "string" && publicUrl(raw.sourceUrl) === expectedSourceUrl
      ? expectedSourceUrl
      : null;
  const asOf = macroTimestamp(raw.asOf);
  if (!sourceUrl || !asOf || !Array.isArray(raw.periods)) return null;

  if (market === "a_share" && raw.valuationCurrency !== "CNY") return null;
  const valuationCurrency: "CNY" | "HKD" = market === "hk_equity" ? "HKD" : "CNY";
  const reportingCurrency: "CNY" | null =
    market === "hk_equity" ? null : raw.reportingCurrency === "CNY" ? "CNY" : null;

  const name = sanitizeEastmoneyText(raw.name, 64);

  const periods: Array<Record<string, unknown>> = [];
  for (const entry of raw.periods.slice(0, 100)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    if (!isDate(row.reportDate)) continue;
    const projectedPeriod: Record<string, unknown> = {
      reportDate: row.reportDate,
      reportType: sanitizeEastmoneyText(row.reportType, 32),
      noticeDate: isDate(row.noticeDate) ? row.noticeDate : null,
    };
    for (const key of EASTMONEY_FUNDAMENTALS_METRIC_KEYS) {
      projectedPeriod[key] = finiteNumberOrNull(row[key]);
    }
    periods.push(projectedPeriod);
    if (periods.length >= MAX_FUNDAMENTALS_PERIODS) break;
  }

  const forecasts: Array<Record<string, unknown>> = [];
  if (market === "a_share" && Array.isArray(raw.forecasts)) {
    for (const entry of raw.forecasts.slice(0, 100)) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const item = entry as Record<string, unknown>;
      if (!isDate(item.reportDate)) continue;
      forecasts.push({
        reportDate: item.reportDate,
        noticeDate: isDate(item.noticeDate) ? item.noticeDate : null,
        metricName: sanitizeEastmoneyText(item.metricName, 48),
        forecastType: sanitizeEastmoneyText(item.forecastType, 24),
        lowerAmount: finiteNumberOrNull(item.lowerAmount),
        upperAmount: finiteNumberOrNull(item.upperAmount),
        lowerChangePct: finiteNumberOrNull(item.lowerChangePct),
        upperChangePct: finiteNumberOrNull(item.upperChangePct),
        summary: sanitizeEastmoneyText(item.summary, 240),
      });
      if (forecasts.length >= MAX_FORECAST_ITEMS) break;
    }
  }

  const rawCov =
    raw.coverage && typeof raw.coverage === "object" && !Array.isArray(raw.coverage)
      ? (raw.coverage as Record<string, unknown>)
      : null;
  const requestedPeriods =
    typeof rawCov?.requestedPeriods === "number" &&
    Number.isInteger(rawCov.requestedPeriods) &&
    rawCov.requestedPeriods >= MIN_FUNDAMENTALS_PERIODS &&
    rawCov.requestedPeriods <= MAX_FUNDAMENTALS_PERIODS
      ? rawCov.requestedPeriods
      : Math.max(MIN_FUNDAMENTALS_PERIODS, periods.length);
  const droppedMalformedRows =
    typeof rawCov?.droppedMalformedRows === "number" &&
    Number.isInteger(rawCov.droppedMalformedRows) &&
    rawCov.droppedMalformedRows >= 0
      ? rawCov.droppedMalformedRows
      : 0;
  const rawGaps = Array.isArray(rawCov?.gaps)
    ? rawCov.gaps.filter(
        (g): g is string => typeof g === "string" && EASTMONEY_FUNDAMENTALS_GAPS.has(g),
      )
    : [];
  const gapsSet = new Set<string>(rawGaps);
  if (market === "hk_equity") {
    gapsSet.add("reporting_currency_unverified");
    gapsSet.add("forecast_not_supported_for_hk");
  } else if (reportingCurrency === null) {
    gapsSet.add("reporting_currency_unverified");
  }

  return {
    provider: "eastmoney",
    market,
    ticker,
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
      empty: periods.length === 0,
      gaps: [...gapsSet],
    },
  };
}

function eastmoneyAnnouncementsView(rawPayload: unknown): Record<string, unknown> | null {
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) return null;
  const raw = rawPayload as Record<string, unknown>;
  if (raw.provider !== "eastmoney") return null;

  const identity = parseCnHkIdentity(raw);
  if (!identity) return null;
  const { market, ticker, securityCode } = identity;

  const expectedSourceUrl = `https://data.eastmoney.com/notices/stock/${securityCode}.html`;
  const sourceUrl =
    typeof raw.sourceUrl === "string" && publicUrl(raw.sourceUrl) === expectedSourceUrl
      ? expectedSourceUrl
      : null;
  const asOf = macroTimestamp(raw.asOf);
  const category =
    typeof raw.category === "string" && ANNOUNCEMENT_CATEGORY_SET.has(raw.category)
      ? raw.category
      : null;
  const page =
    typeof raw.page === "number" &&
    Number.isInteger(raw.page) &&
    raw.page >= MIN_ANNOUNCEMENTS_PAGE &&
    raw.page <= MAX_ANNOUNCEMENTS_PAGE
      ? raw.page
      : null;
  const limit =
    typeof raw.limit === "number" &&
    Number.isInteger(raw.limit) &&
    raw.limit >= MIN_ANNOUNCEMENTS_LIMIT &&
    raw.limit <= MAX_ANNOUNCEMENTS_LIMIT
      ? raw.limit
      : null;

  if (
    !sourceUrl ||
    !asOf ||
    !category ||
    page === null ||
    limit === null ||
    !Array.isArray(raw.items)
  ) {
    return null;
  }

  const totalHits =
    typeof raw.totalHits === "number" && Number.isInteger(raw.totalHits) && raw.totalHits >= 0
      ? raw.totalHits
      : null;

  const items: Array<Record<string, unknown>> = [];
  const seenArtCodes = new Set<string>();
  for (const entry of raw.items.slice(0, 100)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    const artCode =
      typeof item.artCode === "string" && EASTMONEY_ART_CODE_RE.test(item.artCode)
        ? item.artCode
        : null;
    if (!artCode || seenArtCodes.has(artCode)) continue;

    const expectedItemUrl = `https://data.eastmoney.com/notices/detail/${securityCode}/${artCode}.html`;
    if (typeof item.url !== "string" || publicUrl(item.url) !== expectedItemUrl) continue;

    const title = sanitizeEastmoneyText(item.title, 200);
    if (!title || !isDate(item.noticeDate)) continue;

    const publishedAt = isValidAnnouncementPublishedAt(item.publishedAt) ? item.publishedAt : null;
    const categories: string[] = [];
    if (Array.isArray(item.categories)) {
      const seenCats = new Set<string>();
      for (const rawCat of item.categories.slice(0, 20)) {
        const cleaned = sanitizeEastmoneyText(rawCat, 40);
        if (cleaned !== null && !seenCats.has(cleaned)) {
          seenCats.add(cleaned);
          categories.push(cleaned);
          if (categories.length >= 5) break;
        }
      }
    }

    seenArtCodes.add(artCode);
    items.push({
      artCode,
      title,
      noticeDate: item.noticeDate,
      publishedAt,
      categories,
      url: expectedItemUrl,
    });
    if (items.length >= MAX_ANNOUNCEMENTS_LIMIT) break;
  }

  const rawCov =
    raw.coverage && typeof raw.coverage === "object" && !Array.isArray(raw.coverage)
      ? (raw.coverage as Record<string, unknown>)
      : null;
  const requestedLimit =
    typeof rawCov?.requestedLimit === "number" &&
    Number.isInteger(rawCov.requestedLimit) &&
    rawCov.requestedLimit >= MIN_ANNOUNCEMENTS_LIMIT &&
    rawCov.requestedLimit <= MAX_ANNOUNCEMENTS_LIMIT
      ? rawCov.requestedLimit
      : limit;
  const requestedPage =
    typeof rawCov?.requestedPage === "number" &&
    Number.isInteger(rawCov.requestedPage) &&
    rawCov.requestedPage >= MIN_ANNOUNCEMENTS_PAGE &&
    rawCov.requestedPage <= MAX_ANNOUNCEMENTS_PAGE
      ? rawCov.requestedPage
      : page;
  const droppedMalformedRows =
    typeof rawCov?.droppedMalformedRows === "number" &&
    Number.isInteger(rawCov.droppedMalformedRows) &&
    rawCov.droppedMalformedRows >= 0
      ? rawCov.droppedMalformedRows
      : 0;
  const rawGaps = Array.isArray(rawCov?.gaps)
    ? rawCov.gaps.filter(
        (g): g is string => typeof g === "string" && EASTMONEY_ANNOUNCEMENTS_GAPS.has(g),
      )
    : [];
  const gaps = [...new Set(["full_text_unavailable", ...rawGaps])];

  return {
    provider: "eastmoney",
    market,
    ticker,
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
      requestedLimit,
      requestedPage,
      returnedItems: items.length,
      droppedMalformedRows,
      empty: items.length === 0,
      gaps,
    },
  };
}

function isValidFundFlowTime(value: unknown, period: "daily" | "min"): value is string {
  if (typeof value !== "string") return false;
  if (period === "daily") return isDate(value);
  const match = FUND_FLOW_MIN_TIME_RE.exec(value);
  if (!match?.[1] || !isDate(match[1])) return false;
  if (match[2] !== undefined && match[3] !== undefined) {
    const hour = Number(match[2]);
    const minute = Number(match[3]);
    const second = match[4] !== undefined ? Number(match[4]) : 0;
    if (hour > 23 || minute > 59 || second > 59) return false;
  }
  return true;
}

function safeInstrumentLabel(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    value.length > 200 ||
    value.trim().length === 0 ||
    /[<>\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value)
  ) {
    return null;
  }
  const trimmed = value.trim();
  return /^[\p{L}\p{N}\p{M} .,&'’()/+%\-]+$/u.test(trimmed) &&
    !trimmed.startsWith("/") &&
    !trimmed.includes("//")
    ? trimmed
    : null;
}

function eastmoneyFundFlowView(rawPayload: unknown): Record<string, unknown> | null {
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) return null;
  const raw = rawPayload as Record<string, unknown>;
  if (raw.provider !== undefined && raw.provider !== "eastmoney") return null;

  const ticker =
    typeof raw.ticker === "string" && FUND_FLOW_TICKER_RE.test(raw.ticker) ? raw.ticker : null;
  const secid =
    typeof raw.secid === "string" && FUND_FLOW_SECID_RE.test(raw.secid) ? raw.secid : null;
  const currency = raw.currency === "CNY" || raw.currency === "HKD" ? raw.currency : null;
  const period = raw.period === "daily" || raw.period === "min" ? raw.period : null;
  const days =
    typeof raw.days === "number" &&
    Number.isInteger(raw.days) &&
    raw.days >= 1 &&
    raw.days <= MAX_FUND_FLOW_DAYS
      ? raw.days
      : null;
  const asOf = macroTimestamp(raw.asOf);
  const verifiedUrl = typeof raw.sourceUrl === "string" ? publicUrl(raw.sourceUrl) : null;
  const validSourceUrl =
    verifiedUrl !== null &&
    (verifiedUrl.startsWith("https://data.eastmoney.com/zjlx/") ||
      verifiedUrl.startsWith("https://quote.eastmoney.com/hk/"))
      ? verifiedUrl
      : null;

  if (
    !ticker ||
    !secid ||
    !currency ||
    !period ||
    days === null ||
    !asOf ||
    !validSourceUrl ||
    !Array.isArray(raw.rows)
  ) {
    return null;
  }

  const rows: Array<Record<string, unknown>> = [];
  for (const entry of raw.rows.slice(0, MAX_FUND_FLOW_DAYS)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    if (!isValidFundFlowTime(row.time, period)) continue;
    const mainNetInflow =
      typeof row.mainNetInflow === "number" && Number.isFinite(row.mainNetInflow)
        ? row.mainNetInflow
        : null;
    const smallNetInflow =
      typeof row.smallNetInflow === "number" && Number.isFinite(row.smallNetInflow)
        ? row.smallNetInflow
        : null;
    const mediumNetInflow =
      typeof row.mediumNetInflow === "number" && Number.isFinite(row.mediumNetInflow)
        ? row.mediumNetInflow
        : null;
    const largeNetInflow =
      typeof row.largeNetInflow === "number" && Number.isFinite(row.largeNetInflow)
        ? row.largeNetInflow
        : null;
    const superLargeNetInflow =
      typeof row.superLargeNetInflow === "number" && Number.isFinite(row.superLargeNetInflow)
        ? row.superLargeNetInflow
        : null;
    if (
      mainNetInflow === null ||
      smallNetInflow === null ||
      mediumNetInflow === null ||
      largeNetInflow === null ||
      superLargeNetInflow === null
    ) {
      continue;
    }

    const mainNetInflowPct =
      row.mainNetInflowPct === undefined ? null : finiteOrNull(row.mainNetInflowPct);
    const smallNetInflowPct =
      row.smallNetInflowPct === undefined ? null : finiteOrNull(row.smallNetInflowPct);
    const mediumNetInflowPct =
      row.mediumNetInflowPct === undefined ? null : finiteOrNull(row.mediumNetInflowPct);
    const largeNetInflowPct =
      row.largeNetInflowPct === undefined ? null : finiteOrNull(row.largeNetInflowPct);
    const superLargeNetInflowPct =
      row.superLargeNetInflowPct === undefined ? null : finiteOrNull(row.superLargeNetInflowPct);
    const close = row.close === undefined ? null : finiteOrNull(row.close);
    const changePct = row.changePct === undefined ? null : finiteOrNull(row.changePct);
    if (
      mainNetInflowPct === undefined ||
      smallNetInflowPct === undefined ||
      mediumNetInflowPct === undefined ||
      largeNetInflowPct === undefined ||
      superLargeNetInflowPct === undefined ||
      close === undefined ||
      changePct === undefined
    ) {
      continue;
    }

    rows.push({
      time: row.time,
      mainNetInflow,
      smallNetInflow,
      mediumNetInflow,
      largeNetInflow,
      superLargeNetInflow,
      mainNetInflowPct,
      smallNetInflowPct,
      mediumNetInflowPct,
      largeNetInflowPct,
      superLargeNetInflowPct,
      close,
      changePct,
    });
  }

  if (!raw.summary || typeof raw.summary !== "object" || Array.isArray(raw.summary)) return null;
  const s = raw.summary as Record<string, unknown>;
  const latestMainNetInflow =
    s.latestMainNetInflow === undefined ? null : finiteOrNull(s.latestMainNetInflow);
  const averageMainNetInflow =
    s.averageMainNetInflow === undefined ? null : finiteOrNull(s.averageMainNetInflow);
  const latestTime =
    s.latestTime === null || s.latestTime === undefined
      ? null
      : isValidFundFlowTime(s.latestTime, period)
        ? s.latestTime
        : undefined;
  if (
    typeof s.pointCount !== "number" ||
    !Number.isInteger(s.pointCount) ||
    s.pointCount < 0 ||
    typeof s.totalMainNetInflow !== "number" ||
    !Number.isFinite(s.totalMainNetInflow) ||
    typeof s.totalSmallNetInflow !== "number" ||
    !Number.isFinite(s.totalSmallNetInflow) ||
    typeof s.totalMediumNetInflow !== "number" ||
    !Number.isFinite(s.totalMediumNetInflow) ||
    typeof s.totalLargeNetInflow !== "number" ||
    !Number.isFinite(s.totalLargeNetInflow) ||
    typeof s.totalSuperLargeNetInflow !== "number" ||
    !Number.isFinite(s.totalSuperLargeNetInflow) ||
    latestMainNetInflow === undefined ||
    averageMainNetInflow === undefined ||
    latestTime === undefined ||
    typeof s.positiveMainDays !== "number" ||
    !Number.isInteger(s.positiveMainDays) ||
    s.positiveMainDays < 0 ||
    typeof s.negativeMainDays !== "number" ||
    !Number.isInteger(s.negativeMainDays) ||
    s.negativeMainDays < 0
  ) {
    return null;
  }

  const projected: Record<string, unknown> = {
    provider: "eastmoney",
    ticker,
    secid,
    currency,
    period,
    days,
    rows,
    summary: {
      pointCount: s.pointCount,
      totalMainNetInflow: s.totalMainNetInflow,
      totalSmallNetInflow: s.totalSmallNetInflow,
      totalMediumNetInflow: s.totalMediumNetInflow,
      totalLargeNetInflow: s.totalLargeNetInflow,
      totalSuperLargeNetInflow: s.totalSuperLargeNetInflow,
      latestMainNetInflow,
      latestTime,
      averageMainNetInflow,
      positiveMainDays: s.positiveMainDays,
      negativeMainDays: s.negativeMainDays,
    },
    asOf,
    sourceUrl: validSourceUrl,
  };

  if (raw.coverage && typeof raw.coverage === "object" && !Array.isArray(raw.coverage)) {
    const c = raw.coverage as Record<string, unknown>;
    if (
      c.source === EASTMONEY_FUND_FLOW_SOURCE &&
      typeof c.requestedDays === "number" &&
      Number.isInteger(c.requestedDays) &&
      c.requestedDays >= 1 &&
      c.requestedDays <= MAX_FUND_FLOW_DAYS &&
      typeof c.returnedPoints === "number" &&
      Number.isInteger(c.returnedPoints) &&
      c.returnedPoints >= 0 &&
      typeof c.droppedMalformedRows === "number" &&
      Number.isInteger(c.droppedMalformedRows) &&
      c.droppedMalformedRows >= 0 &&
      typeof c.empty === "boolean" &&
      (c.gapReason === null ||
        (typeof c.gapReason === "string" && FUND_FLOW_GAP_REASONS.has(c.gapReason)))
    ) {
      projected.coverage = {
        source: EASTMONEY_FUND_FLOW_SOURCE,
        requestedDays: c.requestedDays,
        returnedPoints: c.returnedPoints,
        droppedMalformedRows: c.droppedMalformedRows,
        empty: c.empty,
        gapReason: c.gapReason,
      };
    }
  }

  return projected;
}

function eastmoneyFindInstrumentView(rawPayload: unknown): Record<string, unknown> | null {
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) return null;
  const raw = rawPayload as Record<string, unknown>;
  const collectedAt = macroTimestamp(raw.collectedAt);
  const query = marketSearchQuerySchema.safeParse(raw.query);
  if (!collectedAt || !query.success || !Array.isArray(raw.results)) return null;
  if (
    raw.sourceUrl !== undefined &&
    publicUrl(String(raw.sourceUrl)) !== EASTMONEY_SEARCH_SOURCE_URL
  ) {
    return null;
  }

  const results: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  for (const entry of raw.results.slice(0, 12)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    const sym = marketSymbolSchema.safeParse(item.symbol);
    if (!sym.success || sym.data === "." || sym.data === ".." || seen.has(sym.data)) continue;
    seen.add(sym.data);
    const name = safeInstrumentLabel(item.name);
    const exchange = safeInstrumentLabel(item.exchange);
    const market =
      typeof item.market === "string" && SAFE_MARKET_KINDS.has(item.market)
        ? item.market
        : undefined;
    results.push({
      symbol: sym.data,
      name,
      exchange,
      ...(market !== undefined ? { market } : {}),
    });
  }

  const gaps = Array.isArray(raw.gaps)
    ? raw.gaps
        .filter((v): v is string => typeof v === "string" && EASTMONEY_SEARCH_GAPS.has(v))
        .slice(0, EASTMONEY_SEARCH_GAPS.size)
    : [];

  return {
    provider: "eastmoney",
    query: query.data,
    collectedAt,
    asOf: collectedAt,
    asOfBasis: "collection_time",
    limit: 12,
    sourceUrl: EASTMONEY_SEARCH_SOURCE_URL,
    results,
    gaps: [...new Set(["search_coverage_unknown", ...gaps])],
  };
}

const MAX_AGENT_REPORT_BYTES = 64 * 1024;
const MAX_AGENT_BRIEF_BYTES = 4 * 1024;
const VALID_SPECIALIST_AGENTS = new Set(["equity", "macro", "quant", "risk"]);

function truncateUtf8Bytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  let bytes = 0;
  let endIndex = 0;
  for (const ch of text) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (bytes + chBytes > maxBytes) break;
    bytes += chBytes;
    endIndex += ch.length;
  }
  return text.slice(0, endIndex);
}

function agentReportView(rawPayload: unknown): Record<string, unknown> | null {
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) return null;
  const raw = rawPayload as Record<string, unknown>;
  const rawReport =
    typeof raw.report === "string"
      ? raw.report
      : typeof raw.markdown === "string"
        ? raw.markdown
        : null;
  if (rawReport === null || rawReport.trim().length === 0) return null;

  const result: Record<string, unknown> = {
    report: truncateUtf8Bytes(rawReport, MAX_AGENT_REPORT_BYTES),
  };
  if (typeof raw.agent === "string" && VALID_SPECIALIST_AGENTS.has(raw.agent)) {
    result.agent = raw.agent;
  }
  if (typeof raw.brief === "string" && raw.brief.trim().length > 0) {
    result.brief = truncateUtf8Bytes(raw.brief, MAX_AGENT_BRIEF_BYTES);
  }
  return result;
}

function secStatementsView(rawPayload: unknown): unknown {
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) return null;
  const raw = rawPayload as Record<string, unknown>;
  const ticker =
    typeof raw.ticker === "string" && /^[A-Z][A-Z0-9.\-]{0,11}$/.test(raw.ticker)
      ? raw.ticker
      : undefined;
  const cik = typeof raw.cik === "string" && /^\d{10}$/.test(raw.cik) ? raw.cik : undefined;
  const statement =
    typeof raw.statement === "string" &&
    (SEC_STATEMENT_TYPES as readonly string[]).includes(raw.statement)
      ? raw.statement
      : undefined;
  const period =
    typeof raw.period === "string" && (SEC_PERIOD_TYPES as readonly string[]).includes(raw.period)
      ? raw.period
      : undefined;
  if (!ticker || !cik || !statement || !period) return null;

  const expectedUrl = `${SEC_COMPANY_FACTS_URL_PREFIX}${cik}.json`;
  if (raw.sourceUrl !== expectedUrl) return null;
  const asOf =
    typeof raw.asOf === "string" && raw.asOf.length <= 40 && dateString.test(raw.asOf)
      ? raw.asOf
      : undefined;
  if (!asOf) return null;

  const entityName =
    typeof raw.entityName === "string" &&
    raw.entityName.trim().length > 0 &&
    raw.entityName.length <= 200 &&
    !/[<>]/.test(raw.entityName)
      ? raw.entityName.trim()
      : null;

  if (!Array.isArray(raw.periods) || raw.periods.length > 3) return null;
  const periods: Record<string, unknown>[] = [];
  for (const item of raw.periods) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (!isDate(rec.periodEnd) || !isDate(rec.filed)) continue;
    if (typeof rec.form !== "string" || !["10-K", "10-K/A", "10-Q", "10-Q/A"].includes(rec.form)) {
      continue;
    }
    if (typeof rec.accession !== "string" || !/^[0-9\-]{10,25}$/.test(rec.accession)) continue;
    if (rec.sourceUrl !== expectedUrl) continue;
    const fiscalYear =
      typeof rec.fiscalYear === "number" &&
      Number.isInteger(rec.fiscalYear) &&
      rec.fiscalYear >= 1900 &&
      rec.fiscalYear <= 9999
        ? rec.fiscalYear
        : null;
    const fiscalPeriod =
      typeof rec.fiscalPeriod === "string" && /^(?:FY|Q[1-4])$/.test(rec.fiscalPeriod)
        ? rec.fiscalPeriod
        : null;
    const currency =
      typeof rec.currency === "string" && /^[A-Z]{3}$/.test(rec.currency) ? rec.currency : null;
    const unit = typeof rec.unit === "string" && units.test(rec.unit) ? rec.unit : null;

    const rawMetrics =
      rec.metrics && typeof rec.metrics === "object" && !Array.isArray(rec.metrics)
        ? (rec.metrics as Record<string, unknown>)
        : {};
    const metrics: Record<string, number | null> = {};
    for (const [k, v] of Object.entries(rawMetrics)) {
      if (!SEC_ALLOWED_METRIC_KEYS.has(k)) continue;
      if (v === null) {
        metrics[k] = null;
      } else if (typeof v === "number" && Number.isFinite(v)) {
        metrics[k] = v;
      }
    }

    periods.push({
      periodEnd: rec.periodEnd,
      fiscalYear,
      fiscalPeriod,
      form: rec.form,
      filed: rec.filed,
      accession: rec.accession,
      currency,
      unit,
      sourceUrl: expectedUrl,
      metrics,
    });
  }

  const rawCov =
    raw.coverage && typeof raw.coverage === "object" && !Array.isArray(raw.coverage)
      ? (raw.coverage as Record<string, unknown>)
      : undefined;
  const coverage = rawCov
    ? {
        source: "sec:edgar",
        standard: "us-gaap",
        requestedLimit:
          typeof rawCov.requestedLimit === "number" &&
          Number.isInteger(rawCov.requestedLimit) &&
          rawCov.requestedLimit >= 1 &&
          rawCov.requestedLimit <= 3
            ? rawCov.requestedLimit
            : periods.length,
        returnedPeriods: periods.length,
        missingMetrics: Array.isArray(rawCov.missingMetrics)
          ? rawCov.missingMetrics.filter(
              (m): m is string => typeof m === "string" && SEC_ALLOWED_METRIC_KEYS.has(m),
            )
          : [],
      }
    : undefined;

  return {
    ticker,
    cik,
    entityName,
    statement,
    period,
    periods,
    sourceUrl: expectedUrl,
    asOf,
    ...(coverage !== undefined ? { coverage } : {}),
  };
}

const QUANT_CALC_METRIC_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  // 估值倍数
  [/\b(?:forward_?pe|fwd_?pe)\b/, "远期市盈率 (Forward PE)"],
  [/\bpe(?:_?ratio)?\b|\bprice\s*\/\s*(?:diluted_?)?eps\b/, "市盈率 (PE)"],
  [/\bpb(?:_?ratio)?\b|\bprice\s*\/\s*(?:bvps|book_?value)\b/, "市净率 (PB)"],
  [/\bps(?:_?ratio)?\b|\b(?:market_?cap|price)\s*\/\s*(?:rev|revenue|sales)\b/, "市销率 (PS)"],
  [/\bev_?ebitda\b|\bev\s*\/\s*ebitda\b/, "企业价值倍数 (EV/EBITDA)"],
  [/\bpeg\b/, "市盈增长比 (PEG)"],
  // 盈利能力与回报
  [/\broe\b|\bnet_?income\s*\/\s*(?:avg_?)?(?:shareholders_?)?equity\b/, "净资产收益率 (ROE)"],
  [/\broa\b|\bnet_?income\s*\/\s*(?:avg_?)?(?:total_?)?assets\b/, "总资产收益率 (ROA)"],
  [/\broic\b/, "投入资本回报率 (ROIC)"],
  [/\bgross_?(?:profit|margin)\b|\b(?:rev|revenue)\b.*\b(?:cogs|cost_?of_?rev)\b/, "毛利率"],
  [/\boperating_?(?:income|profit|margin)\b|\bebit\s*\/\s*(?:rev|revenue)\b/, "营业利润率"],
  [/\bnet_?(?:profit_?)?margin\b|\bnet_?income\s*\/\s*(?:rev|revenue)\b/, "净利率"],
  [/\bebitda_?margin\b|\bebitda\s*\/\s*(?:rev|revenue)\b/, "EBITDA 利润率"],
  // 成长性
  [
    /\b(?:rev|revenue|sales)\b.*\b(?:growth|yoy|qoq|cagr)\b|\(\s*rev\w*\s*-\s*rev\w*\s*\)\s*\/\s*rev\w*/,
    "营收增速",
  ],
  [
    /\b(?:net_?income|profit|earnings|eps)\b.*\b(?:growth|yoy|qoq|cagr)\b|\(\s*(?:ni|net_?income|eps)\w*\s*-\s*(?:ni|net_?income|eps)\w*\s*\)\s*\/\s*(?:ni|net_?income|eps)\w*/,
    "利润增速",
  ],
  // 现金流与资产负债
  [/\bfcf_?yield\b|\bfcf\s*\/\s*market_?cap\b/, "自由现金流收益率"],
  [/\bfcf_?margin\b|\bfcf\s*\/\s*(?:rev|revenue)\b/, "自由现金流利润率"],
  [
    /\bfcf\b|\boperating_?cash_?flow\s*-\s*(?:abs\s*\()?\s*capex\b|\bocf\s*-\s*capex\b/,
    "自由现金流 (FCF)",
  ],
  [/\bnet_?debt\b|\b(?:total_?)?debt\s*-\s*cash\b/, "净债务"],
  [/\bdebt_?to_?equity\b|\b(?:total_?)?debt\s*\/\s*equity\b/, "资产负债率 / 债务权益比"],
  [/\binterest_?coverage\b|\bebit\s*\/\s*interest\b/, "利息保障倍数"],
  [/\bcurrent_?ratio\b|\bcurrent_?assets\s*\/\s*current_?liabilities\b/, "流动比率"],
  // 组合、估值空间与价格区间
  [
    /\b(?:upside|downside)\b|\b(?:target|intrinsic|fair)\w*\s*-\s*(?:price|spot|close)\b/,
    "估值涨跌空间",
  ],
  [/\bweight\b|\bmarket_?value\s*\/\s*total\w*\b/, "持仓权重测算"],
  [/\bspread\b|\b10y\b.*\b(?:2y|3m)\b/, "利差测算"],
  [/\bdrawdown\b|\b(?:close|price)\s*-\s*high\w*\b/, "区间回撤 / 距离高点"],
  [/\bdividend_?yield\b|\bdiv\w*\s*\/\s*price\b/, "股息率"],
  [/\bcagr\b|\bpow\s*\(|(?:\^|\*\*)\s*\(\s*1\s*\//, "复合年化增速 (CAGR)"],
];

const ALLOWED_QUANT_CALC_METRIC_LABELS: ReadonlySet<string> = new Set(
  QUANT_CALC_METRIC_RULES.map(([, label]) => label),
);

export function inferQuantCalcMetricLabel(rawPayload: unknown): string | undefined {
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
    return undefined;
  }
  const raw = rawPayload as Record<string, unknown>;
  if (
    typeof raw.metricLabel === "string" &&
    ALLOWED_QUANT_CALC_METRIC_LABELS.has(raw.metricLabel)
  ) {
    return raw.metricLabel;
  }
  if (typeof raw.expression !== "string" || raw.expression.trim().length === 0) {
    return undefined;
  }
  const expr = raw.expression.toLowerCase();
  for (const [pattern, label] of QUANT_CALC_METRIC_RULES) {
    if (pattern.test(expr)) {
      return label;
    }
  }
  return undefined;
}

export function evidenceView(record: EvidenceRecord): EvidenceRecord {
  if (record.kind === "agent_report") {
    return {
      ...record,
      url: publicUrl(record.url),
      rawPayload: agentReportView(record.rawPayload),
    };
  }
  if (record.kind === "data" && record.source === "yahoo:comps") {
    const payload = projectYahooComps(record.rawPayload, record.title, record.url, record.asOf);
    return { ...record, url: payload?.sourceUrl ?? null, rawPayload: payload };
  }
  if (
    record.kind === "data" &&
    (record.source === "yahoo:profile" ||
      record.source === "yahoo:estimates" ||
      record.source === "yahoo:ownership")
  ) {
    const payload = projectYahooSummary(
      record.rawPayload,
      record.source === "yahoo:profile"
        ? "profile"
        : record.source === "yahoo:ownership"
          ? "ownership"
          : "estimates",
      record.title,
      record.url,
      record.asOf,
    );
    return { ...record, url: payload?.sourceUrl ?? null, rawPayload: payload };
  }
  const fields =
    record.kind === "compute" && record.source.startsWith("quant:")
      ? computeFields
      : record.kind === "data"
        ? Object.hasOwn(dataFields, record.source)
          ? dataFields[record.source]
          : undefined
        : undefined;
  const research =
    record.kind === "data" &&
    ["yahoo:find_instrument", "yahoo:news", "yahoo:corporate_actions"].includes(record.source);
  const eastmoneySearch = record.kind === "data" && record.source === "eastmoney:find_instrument";
  const projected = research
    ? projectYahooResearch(record.source, record.rawPayload)
    : eastmoneySearch
      ? eastmoneyFindInstrumentView(record.rawPayload)
      : record.kind === "data" && record.source === EASTMONEY_FUND_FLOW_SOURCE
        ? eastmoneyFundFlowView(record.rawPayload)
        : record.kind === "data" && record.source === EASTMONEY_FUNDAMENTALS_SOURCE
          ? eastmoneyFundamentalsView(record.rawPayload)
          : record.kind === "data" && record.source === EASTMONEY_ANNOUNCEMENTS_SOURCE
            ? eastmoneyAnnouncementsView(record.rawPayload)
            : record.kind === "data" && record.source === "macro:series"
              ? macroSeriesView(record.rawPayload)
              : record.kind === "data" && record.source === "sec:statements"
                ? secStatementsView(record.rawPayload)
                : record.kind === "data" && record.source === "yahoo:markets"
                  ? yahooMarketsView(record.rawPayload)
                  : record.kind === "data" && record.source === "polymarket:prediction_markets"
                    ? predictionMarketView(record.rawPayload)
                    : fields
                      ? (project(record.rawPayload, fields) ?? null)
                      : null;
  const raw = record.rawPayload as Record<string, unknown> | null;
  const dcfInputs =
    record.kind === "compute" && record.source === "quant:dcf" && raw?.dcfInputs !== undefined
      ? dcfInputsView(raw.dcfInputs, raw.inputEvidenceIds)
      : null;
  const rsi = rsiObservations(record);
  const calcMetricLabel =
    record.kind === "compute" && record.source === "quant:calc"
      ? inferQuantCalcMetricLabel(record.rawPayload)
      : undefined;
  const basePayload =
    rsi.length && projected && typeof projected === "object" && !Array.isArray(projected)
      ? { ...projected, results: rsi }
      : dcfInputs && projected && typeof projected === "object"
        ? { ...projected, dcfInputs }
        : projected;
  const payload =
    calcMetricLabel &&
    basePayload !== null &&
    typeof basePayload === "object" &&
    !Array.isArray(basePayload)
      ? { ...basePayload, metricLabel: calcMetricLabel }
      : basePayload;
  // Only a risk computation may expose the server-recorded price-series reference.
  const historyId =
    record.kind === "compute" &&
    record.source === "quant:risk" &&
    record.rawPayload &&
    typeof record.rawPayload === "object"
      ? (record.rawPayload as Record<string, unknown>).riskPriceHistoryEvidenceId
      : undefined;
  return {
    ...record,
    ...((research || eastmoneySearch) &&
    projected &&
    typeof projected === "object" &&
    "asOf" in projected &&
    typeof projected.asOf === "string"
      ? { asOf: projected.asOf }
      : {}),
    ...(record.kind === "data_gap" ? { summary: gapSummary(record) } : {}),
    url: publicUrl(record.url),
    rawPayload:
      typeof historyId === "string" &&
      /^ev_[0-9a-f]{8}$/.test(historyId) &&
      payload &&
      typeof payload === "object" &&
      !Array.isArray(payload)
        ? { ...payload, riskPriceHistoryEvidenceId: historyId }
        : payload,
  };
}

function gapSummary(record: EvidenceRecord): string {
  const payload = record.rawPayload;
  if (
    ["yahoo:profile", "yahoo:estimates", "yahoo:comps", "yahoo:ownership"].includes(
      record.source,
    ) &&
    payload &&
    typeof payload === "object" &&
    "partial" in payload &&
    payload.partial === true
  ) {
    return "部分字段缺失或无效；请结合对应数据证据及覆盖缺口使用。";
  }
  return "数据源请求失败；请检查数据源状态或重试。未取得可引用的数据。";
}

export function reportView(bundle: ReportBundle): ReportBundle {
  return {
    ...bundle,
    researchOverview: validatedOverview(bundle.researchOverview, bundle),
    marketSnapshots:
      bundle.marketSnapshots === undefined ? undefined : frozenMarketSnapshots(bundle),
    frozenEvidence: bundle.frozenEvidence.map(evidenceView),
  };
}

export function eventView(event: WorkbenchEvent, record?: EvidenceRecord | null): WorkbenchEvent {
  if (event.type === "run.completed" && event.bundle)
    return { ...event, bundle: reportView(event.bundle) };
  if (event.type === "evidence.recorded") {
    const view = record ? evidenceView(record) : null;
    return {
      ...event,
      ...(event.kind === "data_gap"
        ? {
            summary: record
              ? gapSummary(record)
              : "数据源请求失败；请检查数据源状态或重试。未取得可引用的数据。",
          }
        : {}),
      url: view ? view.url : publicUrl(event.url),
      asOf: view?.asOf ?? event.asOf,
      rawPayload: view?.rawPayload ?? null,
    };
  }
  return event;
}

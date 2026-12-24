import type { EvidenceRecord, ReportBundle, WorkbenchEvent } from "@anchor/shared";

const isDate = (value: unknown): value is string => typeof value === "string" && /^\\d{4}-\\d{2}-\\d{2}$/.test(value);
const sourceView = (value: unknown) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  return {
    unit: typeof item.unit === "string" ? item.unit : null,
    end: typeof item.end === "string" ? item.end : null,
    value: typeof item.value === "number" ? item.value : null,
  };
};
import { projectYahooComps } from "../mcp/providers/yahoo-comps.js";
import { projectYahooResearch } from "../mcp/providers/yahoo-research.js";
import { projectYahooSummary } from "../mcp/providers/yahoo-summary.js";
import { frozenMarketSnapshots } from "./market-snapshot.js";
import { rsiObservations, validatedOverview } from "./research-overview.js";

const dataFields: Record<string, readonly string[]> = {
  "yahoo:quote": [
    "price",
    "changePercent",
    "marketCap",
    "currency",
    "asOf",
    "trailingPE",
    "fiftyTwoWeekLow",
    "fiftyTwoWeekHigh",
  ],
  "yahoo:price_history": [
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
  ],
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
  "longport:financial_report_latest": ["indicators", "indicator_value", "yoy", "currency"],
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
];
const numericString = /^-?\d{1,22}(?:\.\d{1,16})?%?$/;
const dateString = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/;
const units = /^(?:USD|HKD|CNY|EUR|JPY|GBP|SGD|CAD|AUD|shares|USD\/shares|pure)$/;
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
]);

function project(value: unknown, fields: readonly string[], depth = 0, field = ""): unknown {
  if (depth > 5) return undefined;
  if (field === "alignmentDroppedDates") return typeof value === "boolean" ? value : undefined;
  if (field === "priceBasis")
    return typeof value === "string" &&
      ["provider_close", "split_dividend_adjusted", "unknown"].includes(value)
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

const macroSeriesIds = new Set([
  "CUSR0000SA0",
  "LNS14000000",
  "DGS1",
  "DGS2",
  "DGS5",
  "DGS7",
  "DGS10",
  "DGS20",
  "DGS30",
]);
const macroSourceUrls = new Set([
  "https://api.bls.gov/publicAPI/v2/timeseries/data/",
  "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve",
]);
const macroDatePattern = /^\d{4}-\d{2}-\d{2}$/;
const macroTimestampPattern =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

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
    return macroSourceUrls.has(url.href) ? url.href : null;
  } catch {
    return null;
  }
}

function macroSeriesView(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const seriesId = raw.seriesId;
  const source = raw.source;
  const frequency = raw.frequency;
  const unit = raw.unit;
  if (
    typeof seriesId !== "string" ||
    !macroSeriesIds.has(seriesId) ||
    (source !== "BLS" && source !== "Treasury") ||
    (frequency !== "monthly" && frequency !== "daily") ||
    (unit !== "index" && unit !== "percent") ||
    (source === "BLS" && frequency !== "monthly") ||
    (source === "Treasury" && frequency !== "daily") ||
    (seriesId === "CUSR0000SA0" && unit !== "index") ||
    (seriesId !== "CUSR0000SA0" && unit !== "percent") ||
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
      typeof row.date !== "string" ||
      !macroDatePattern.test(row.date) ||
      !Number.isFinite(Date.parse(`${row.date}T00:00:00Z`)) ||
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
    .filter((period): period is string => typeof period === "string" && period.length <= 20);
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
    if (parsed.hostname === "finance.yahoo.com" && parsed.pathname === "/lookup/" && !parsed.search)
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
      ["polymarket.com", "www.polymarket.com"].includes(parsed.hostname) &&
      /^\/event\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)?$/.test(parsed.pathname)
    )
      return parsed.href;
  } catch {
    /* no public link */
  }
  return null;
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
  const projected = research
    ? projectYahooResearch(record.source, record.rawPayload)
    : record.kind === "data" && record.source === "macro:series"
      ? macroSeriesView(record.rawPayload)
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
  const payload =
    rsi.length && projected && typeof projected === "object" && !Array.isArray(projected)
      ? { ...projected, results: rsi }
      : dcfInputs && projected && typeof projected === "object"
        ? { ...projected, dcfInputs }
        : projected;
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
    ...(research &&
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

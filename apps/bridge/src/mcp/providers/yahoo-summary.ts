import YahooFinance from "yahoo-finance2";
import { ExtendedCookieJar } from "yahoo-finance2/lib/cookieJar";
import type { QuoteSummaryModules } from "yahoo-finance2/modules/quoteSummary";
import { DataSourceError } from "./data-source-error.js";

export type YahooSummaryKind = "profile" | "estimates" | "ownership";
const modules = {
  profile: [
    "price",
    "assetProfile",
    "summaryProfile",
    "summaryDetail",
    "defaultKeyStatistics",
    "financialData",
  ],
  estimates: [
    "price",
    "financialData",
    "earningsTrend",
    "recommendationTrend",
    "earningsHistory",
    "calendarEvents",
  ],
  ownership: [
    "price",
    "institutionOwnership",
    "fundOwnership",
    "majorHoldersBreakdown",
    "insiderTransactions",
  ],
} satisfies Record<YahooSummaryKind, QuoteSummaryModules[]>;

export interface YahooSummaryOptions {
  client?:
    | {
        quoteSummary: (
          symbol: string,
          query: { modules: QuoteSummaryModules[]; formatted: false },
          options: {
            validateResult: false;
            fetchOptions: { signal: AbortSignal };
            fetch: typeof fetch;
          },
        ) => Promise<unknown>;
      }
    | undefined;
  now?: (() => Date) | undefined;
  signal?: AbortSignal | undefined;
}

export function summaryTicker(value: unknown): string | null {
  const ticker = typeof value === "string" ? value.trim().toUpperCase() : "";
  return /^[A-Z0-9^][A-Z0-9.^=\-]{0,31}$/.test(ticker) ? ticker : null;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype
    ? (value as Record<string, unknown>)
    : {};
}

export class YahooSummaryInvalidFieldError extends DataSourceError {
  constructor(
    readonly fieldPath: string,
    readonly expected: string,
  ) {
    super({
      source: "yahoo",
      message: `Yahoo Finance 字段 ${fieldPath} 不是合法的 ${expected}。`,
      guidance: "请重试 Yahoo Finance，或披露该字段数据缺口。",
    });
  }
}

type RawFieldKind = "number" | "nonnegative" | "shares" | "fraction" | "date";

function rawFieldValue(value: unknown, fieldPath: string, kind: RawFieldKind): unknown {
  if (value === null || value === undefined) return value;
  if (kind === "date" && value instanceof Date) {
    if (Number.isFinite(value.getTime())) return value;
    throw new YahooSummaryInvalidFieldError(fieldPath, kind);
  }
  let normalized: unknown = value;
  if (normalized && typeof normalized === "object") {
    const input = record(normalized);
    if (
      Object.keys(input).some((key) => !["raw", "fmt", "longFmt"].includes(key)) ||
      !Object.hasOwn(input, "raw") ||
      !Object.hasOwn(input, "fmt") ||
      !(
        (typeof input.fmt === "string" && input.fmt.trim().length > 0) ||
        (kind !== "date" && input.fmt === null)
      ) ||
      (Object.hasOwn(input, "longFmt") && typeof input.longFmt !== "string")
    )
      throw new YahooSummaryInvalidFieldError(fieldPath, kind);
    normalized = input.raw as unknown;
  }
  if (kind === "date") {
    if (typeof normalized === "number" && Number.isFinite(normalized)) {
      const milliseconds = Math.abs(normalized) > 100_000_000_000 ? normalized : normalized * 1000;
      const parsed = new Date(milliseconds);
      if (
        Number.isFinite(parsed.getTime()) &&
        parsed.getUTCFullYear() >= 1900 &&
        parsed.getUTCFullYear() <= 2200
      )
        return normalized;
    }
    if (typeof normalized === "string" && date(normalized) !== null) return normalized;
    throw new YahooSummaryInvalidFieldError(fieldPath, kind);
  }
  if (typeof normalized !== "number" || !Number.isFinite(normalized) || Math.abs(normalized) > 1e18)
    throw new YahooSummaryInvalidFieldError(fieldPath, kind);
  if (kind === "nonnegative" && normalized < 0)
    throw new YahooSummaryInvalidFieldError(fieldPath, kind);
  if (kind === "shares" && (!Number.isSafeInteger(normalized) || normalized < 0))
    throw new YahooSummaryInvalidFieldError(fieldPath, kind);
  if (kind === "fraction" && (normalized < 0 || normalized > 1))
    throw new YahooSummaryInvalidFieldError(fieldPath, kind);
  return normalized;
}

function validateRawField(
  input: Record<string, unknown>,
  field: string,
  fieldPath: string,
  kind: RawFieldKind,
) {
  if (Object.hasOwn(input, field)) rawFieldValue(input[field], fieldPath, kind);
}

function validateRawOwnershipRows(
  raw: unknown,
  module: string,
  key: string,
  fields: readonly [string, RawFieldKind][],
) {
  if (raw === null || raw === undefined) return;
  const input = record(raw);
  if (!Object.hasOwn(input, key) || input[key] === null || input[key] === undefined) return;
  if (!Array.isArray(input[key]))
    throw new YahooSummaryInvalidFieldError(`${module}.${key}`, "array");
  for (const [index, value] of input[key].entries()) {
    const row = record(value);
    if (Object.keys(row).length === 0)
      throw new YahooSummaryInvalidFieldError(`${module}.${key}[${index}]`, "object");
    for (const [field, kind] of fields)
      validateRawField(row, field, `${module}.${key}[${index}].${field}`, kind);
  }
}

export function validateRawYahooSummaryPayload(raw: unknown, kind: YahooSummaryKind) {
  const input = record(raw);
  validateRawField(record(input.price), "regularMarketTime", "price.regularMarketTime", "date");
  if (kind === "profile") {
    for (const field of ["trailingPE", "forwardPE", "priceToSalesTrailing12Months"])
      validateRawField(record(input.summaryDetail), field, `summaryDetail.${field}`, "number");
    for (const field of [
      "priceToBook",
      "enterpriseToRevenue",
      "enterpriseToEbitda",
      "trailingEps",
      "forwardEps",
      "bookValue",
    ])
      validateRawField(
        record(input.defaultKeyStatistics),
        field,
        `defaultKeyStatistics.${field}`,
        "number",
      );
  }
  if (kind === "ownership") {
    const holderFields: readonly [string, RawFieldKind][] = [
      ["reportDate", "date"],
      ["position", "shares"],
      ["value", "nonnegative"],
      ["pctHeld", "fraction"],
      ["pctChange", "number"],
    ];
    const insiderFields: readonly [string, RawFieldKind][] = [
      ["startDate", "date"],
      ["shares", "shares"],
      ["value", "nonnegative"],
    ];
    validateRawOwnershipRows(
      input.institutionOwnership,
      "institutionOwnership",
      "ownershipList",
      holderFields,
    );
    validateRawOwnershipRows(input.fundOwnership, "fundOwnership", "ownershipList", holderFields);
    validateRawOwnershipRows(
      input.insiderTransactions,
      "insiderTransactions",
      "transactions",
      insiderFields,
    );
    const major = record(input.majorHoldersBreakdown);
    for (const field of [
      "insidersPercentHeld",
      "institutionsPercentHeld",
      "institutionsFloatPercentHeld",
    ])
      validateRawField(major, field, `majorHoldersBreakdown.${field}`, "fraction");
    validateRawField(
      major,
      "institutionsCount",
      "majorHoldersBreakdown.institutionsCount",
      "shares",
    );
  }
}

function unwrapYahooSummaryResponse(raw: unknown): unknown {
  const envelope = record(raw);
  const summary = record(envelope.quoteSummary);
  const result = summary.result;
  return Array.isArray(result) && result.length === 1 ? result[0] : raw;
}

const currencies = new Set([...Intl.supportedValuesOf("currency"), "GBp", "ZAc", "ILA"]);
const currency = (v: unknown) => (typeof v === "string" && currencies.has(v) ? v : null);
function date(v: unknown) {
  if (typeof v === "number" && Number.isFinite(v)) {
    const milliseconds = Math.abs(v) > 100_000_000_000 ? v : v * 1000;
    const epoch = new Date(milliseconds);
    if (Number.isFinite(epoch.getTime())) return date(epoch);
  }
  if (v && typeof v === "object") {
    const input = record(v);
    if (Object.hasOwn(input, "raw")) return date(input.raw);
  }
  const d =
    v instanceof Date
      ? v
      : typeof v === "string" && /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z)?$/.test(v)
        ? new Date(v)
        : null;
  if (!d || !Number.isFinite(d.getTime())) return null;
  const iso = d.toISOString();
  if (d.getUTCFullYear() < 1900 || d.getUTCFullYear() > 2200) return null;
  if (typeof v !== "string") return iso;
  const expected =
    v.length === 10 ? iso.slice(0, 10) : v.length === 20 ? `${iso.slice(0, 19)}Z` : iso;
  return v === expected ? iso : null;
}
const numeric = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 1e18
    ? v
    : v && typeof v === "object" && typeof record(v).raw === "number"
      ? numeric(record(v).raw)
      : null;
const nonnegative = (v: unknown) => {
  const n = numeric(v);
  return n !== null && n >= 0 ? n : null;
};
const positive = (v: unknown) => {
  const n = numeric(v);
  return n !== null && n > 0 ? n : null;
};
const count = (v: unknown) => {
  const n = nonnegative(v);
  return n !== null && Number.isSafeInteger(n) && n <= 1e10 ? n : null;
};
const fraction = (v: unknown) => {
  const n = numeric(v);
  return n !== null && Math.abs(n) <= 1e4 ? n : null;
};
const methodology = (v: unknown) => (v === "gaap" || v === "nongaap" ? v : null);
const text = (v: unknown, max = 160) =>
  typeof v === "string" &&
  v.trim() &&
  v.length <= max &&
  Buffer.byteLength(v) <= 10_000 &&
  // biome-ignore lint/suspicious/noControlCharactersInRegex: provider text must exclude control characters
  !/[\u0000-\u001f\u007f]/.test(v)
    ? v
    : null;
const quoteType = (v: unknown) =>
  typeof v === "string" &&
  [
    "EQUITY",
    "ETF",
    "MUTUALFUND",
    "INDEX",
    "CURRENCY",
    "CRYPTOCURRENCY",
    "FUTURE",
    "OPTION",
    "BOND",
    "OTHER",
  ].includes(v)
    ? v
    : null;

type Fields = Record<string, (v: unknown) => unknown>;
const nums = (keys: string[], validate = numeric): Fields =>
  Object.fromEntries(keys.map((key) => [key, validate]));
const profileFields: Record<string, Fields> = {
  assetProfile: {
    sector: text,
    industry: text,
    country: text,
    fullTimeEmployees: count,
    longBusinessSummary: (v) => text(v, 5000),
  },
  summaryProfile: {
    sector: text,
    industry: text,
    country: text,
    fullTimeEmployees: count,
    longBusinessSummary: (v) => text(v, 5000),
  },
  summaryDetail: {
    ...nums(["trailingPE", "forwardPE", "priceToSalesTrailing12Months", "beta"]),
    ...nums(["marketCap", "dividendRate", "totalAssets", "navPrice"], nonnegative),
    ...nums(["dividendYield", "payoutRatio", "yield"], fraction),
    currency,
  },
  defaultKeyStatistics: {
    ...nums([
      "enterpriseValue",
      "forwardPE",
      "priceToBook",
      "enterpriseToRevenue",
      "enterpriseToEbitda",
      "trailingEps",
      "forwardEps",
      "bookValue",
      "beta",
      "pegRatio",
    ]),
    ...nums(["sharesOutstanding", "floatShares"], nonnegative),
    totalAssets: nonnegative,
    yield: fraction,
    ...nums(["profitMargins", "earningsQuarterlyGrowth"], fraction),
    lastFiscalYearEnd: date,
    nextFiscalYearEnd: date,
    mostRecentQuarter: date,
  },
  financialData: {
    ...nums(["totalCash", "totalDebt", "totalRevenue"], nonnegative),
    ...nums(["ebitda", "grossProfits", "freeCashflow", "operatingCashflow", "debtToEquity"]),
    ...nums(["currentRatio", "quickRatio"], nonnegative),
    ...nums(
      [
        "grossMargins",
        "operatingMargins",
        "profitMargins",
        "returnOnAssets",
        "returnOnEquity",
        "revenueGrowth",
        "earningsGrowth",
      ],
      fraction,
    ),
    financialCurrency: currency,
  },
};
const targets: Fields = {
  ...nums(["targetLowPrice", "targetMeanPrice", "targetMedianPrice", "targetHighPrice"], positive),
  numberOfAnalystOpinions: count,
  recommendationMean: (v) => (typeof v === "number" && v >= 1 && v <= 5 ? v : null),
  recommendationKey: (v) =>
    typeof v === "string" && ["strong_buy", "buy", "hold", "sell", "strong_sell"].includes(v)
      ? v
      : null,
};
const estimates: Record<string, Fields> = {
  earningsEstimate: {
    ...nums(["avg", "low", "high", "yearAgoEps"]),
    numberOfAnalysts: count,
    growth: fraction,
    earningsCurrency: currency,
  },
  revenueEstimate: {
    ...nums(["avg", "low", "high", "yearAgoRevenue"], nonnegative),
    numberOfAnalysts: count,
    growth: fraction,
    revenueCurrency: currency,
  },
  epsTrend: {
    ...nums(["current", "7daysAgo", "30daysAgo", "60daysAgo", "90daysAgo"]),
    epsTrendCurrency: currency,
  },
  epsRevisions: {
    ...nums(
      [
        "upLast7days",
        "upLast30days",
        "upLast90days",
        "downLast7Days",
        "downLast30days",
        "downLast90days",
      ],
      count,
    ),
    epsRevisionsCurrency: currency,
  },
};
const recommendations = nums(["strongBuy", "buy", "hold", "sell", "strongSell"], count);
const historyFields: Fields = {
  ...nums(["epsActual", "epsEstimate", "epsDifference"]),
  surprisePercent: fraction,
  currency,
};
const calendarFields: Fields = {
  ...nums(["earningsAverage", "earningsLow", "earningsHigh"]),
  ...nums(["revenueAverage", "revenueLow", "revenueHigh"], nonnegative),
  isEarningsDateEstimate: (v) => (typeof v === "boolean" ? v : null),
  defaultMethodology: methodology,
};
const forecastPeriods = ["0q", "+1q", "0y", "+1y"];
const historyPeriods = ["-1q", "-2q", "-3q", "-4q"];
const recommendationPeriods = ["0m", "-1m", "-2m", "-3m"];

const FUND_ONLY_PROFILE_FIELDS = new Set(["totalAssets", "navPrice", "yield"]);

function fields(
  raw: unknown,
  validators: Fields,
  path: string,
  missing: Set<string>,
  skipAbsentKeys?: ReadonlySet<string>,
) {
  const input = record(raw);
  const result: Record<string, unknown> = {};
  for (const [key, validate] of Object.entries(validators)) {
    const rawVal = input[key];
    const v = validate(rawVal);
    if (v === null) {
      if (skipAbsentKeys?.has(key) && (rawVal === undefined || rawVal === null)) {
        continue;
      }
      missing.add(`${path}.${key}`);
    } else {
      result[key] = v;
    }
  }
  return result;
}

function checkRange(
  result: Record<string, unknown>,
  low: string,
  high: string,
  middle: string[],
  path: string,
  missing: Set<string>,
) {
  const lo = numeric(result[low]);
  const hi = numeric(result[high]);
  for (const key of [low, high, ...middle]) {
    const n = numeric(result[key]);
    if (
      (lo !== null && hi !== null && lo > hi) ||
      (middle.includes(key) && n !== null && ((lo !== null && n < lo) || (hi !== null && n > hi)))
    ) {
      delete result[key];
      missing.add(`${path}.${key}`);
    }
  }
}

function clearFields(
  result: Record<string, unknown>,
  keys: string[],
  path: string,
  missing: Set<string>,
) {
  for (const key of keys) {
    delete result[key];
    missing.add(`${path}.${key}`);
  }
}

function rows(
  raw: unknown,
  periods: string[],
  path: string,
  missing: Set<string>,
  parse: (row: Record<string, unknown>, path: string) => Record<string, unknown> | null,
) {
  const input = Array.isArray(raw) ? raw.slice(0, 24).map(record) : [];
  if (Array.isArray(raw) && raw.length > 24) missing.add(`${path}.limit`);
  if (input.some((row) => typeof row.period !== "string" || !periods.includes(row.period)))
    missing.add(`${path}.invalidPeriod`);
  const output: Record<string, unknown>[] = [];
  for (const period of periods) {
    const matches = input.filter((row) => row.period === period);
    const rowPath = `${path}.${period}`;
    const parsed = matches.length === 1 && matches[0] ? parse(matches[0], rowPath) : null;
    if (parsed && Object.keys(parsed).length) output.push({ period, ...parsed });
    else missing.add(rowPath);
  }
  return output;
}

// Yahoo's period labels are relative to the current consensus. Allow a recently
// ended period pending publication, including 52/53-week fiscal calendars.
const forecastWindows: Record<string, readonly [number, number]> = {
  "0q": [-120, 110],
  "+1q": [-50, 220],
  "0y": [-180, 380],
  "+1y": [150, 780],
};

function validForecastDates(raw: unknown, collectedAt: string, missing: Set<string>) {
  const input = Array.isArray(raw) ? raw.slice(0, 24).map(record) : [];
  const dates = new Map<string, string>();
  for (const period of forecastPeriods) {
    const candidates = input.filter((row) => row.period === period);
    const end = candidates.length === 1 ? date(candidates[0]?.endDate) : null;
    if (end) dates.set(period, end);
  }
  const day = 86_400_000;
  for (const [current, next, min, max] of [
    ["0q", "+1q", 60, 122],
    ["0y", "+1y", 330, 400],
  ] as const) {
    const first = dates.get(current);
    const second = dates.get(next);
    if (first && second) {
      const distance = (Date.parse(second) - Date.parse(first)) / day;
      if (distance < min || distance > max) {
        dates.delete(current);
        dates.delete(next);
      }
    }
  }
  for (const period of forecastPeriods) {
    const end = dates.get(period);
    const window = forecastWindows[period];
    const offset = end
      ? (Date.parse(end.slice(0, 10)) - Date.parse(collectedAt.slice(0, 10))) / day
      : Number.NaN;
    if (!window || !end || offset < window[0] || offset > window[1]) {
      dates.delete(period);
      missing.add(`earningsTrend.${period}.endDate`);
    }
  }
  return dates;
}

function dates(raw: unknown, path: string, missing: Set<string>) {
  const input = Array.isArray(raw) ? raw : [];
  const output = input
    .slice(0, 4)
    .map(date)
    .filter((v): v is string => v !== null);
  if (!output.length || output.length !== input.length) missing.add(path);
  return [...new Set(output)].sort();
}

const ownershipLimit = 30;
const shares = (v: unknown) => {
  const n = nonnegative(v);
  return n !== null && Number.isSafeInteger(n) ? n : null;
};
const holderFields: Fields = {
  organization: text,
  reportDate: date,
  position: shares,
  value: nonnegative,
  pctHeld: (v) => (typeof v === "number" && v >= 0 && v <= 1 ? v : null),
  pctChange: (v) => (typeof v === "number" && v >= -1 && v <= 1e4 ? v : null),
};
const insiderFields: Fields = {
  filerName: text,
  filerRelation: text,
  transactionText: (v) => text(v, 300),
  startDate: date,
  shares,
  value: nonnegative,
  ownership: (v) => (v === "D" || v === "I" ? v : null),
};
const majorHolderFields: Fields = {
  ...nums(
    ["insidersPercentHeld", "institutionsPercentHeld", "institutionsFloatPercentHeld"],
    (v) => (typeof v === "number" && v >= 0 && v <= 1 ? v : null),
  ),
  institutionsCount: count,
};

function ownershipRows(raw: unknown, module: string, collectedAt: string, missing: Set<string>) {
  const insider = module === "insiderTransactions";
  const key = insider ? "transactions" : "ownershipList";
  const path = `${module}.${key}`;
  const input = record(raw)[key];
  if (!Array.isArray(input) || !input.length) missing.add(path);
  if (Array.isArray(input) && input.length > ownershipLimit) missing.add(`${path}.limit`);
  const rows: Record<string, unknown>[] = [];
  for (const [index, row] of (Array.isArray(input)
    ? input.slice(0, ownershipLimit)
    : []
  ).entries()) {
    const rowPath = `${path}[${index}]`;
    const parsed = fields(row, insider ? insiderFields : holderFields, rowPath, missing);
    const dateKey = insider ? "startDate" : "reportDate";
    const reportDate = parsed[dateKey];
    if (typeof reportDate === "string" && reportDate.slice(0, 10) > collectedAt.slice(0, 10)) {
      delete parsed[dateKey];
      missing.add(`${rowPath}.${dateKey}`);
    }
    if (
      !(insider ? parsed.filerName : parsed.organization) ||
      ![insider ? parsed.shares : parsed.position, parsed.value, parsed.pctHeld].some(
        (v) => typeof v === "number",
      )
    ) {
      missing.add(rowPath);
      continue;
    }
    rows.push({ sourceIndex: index, ...parsed });
  }
  if (rows.some((row) => row.value !== undefined)) missing.add(`${module}.valueCurrency`);
  return { [key]: rows, valueCurrency: null };
}

function normalizeOwnership(
  input: Record<string, unknown>,
  result: Record<string, unknown>,
  collectedAt: string,
  missing: Set<string>,
) {
  let hasData = false;
  for (const module of ["institutionOwnership", "fundOwnership", "insiderTransactions"]) {
    const data = ownershipRows(input[module], module, collectedAt, missing);
    result[module] = data;
    hasData ||= Object.values(data).some((v) => Array.isArray(v) && v.length > 0);
  }
  const major = fields(
    input.majorHoldersBreakdown,
    majorHolderFields,
    "majorHoldersBreakdown",
    missing,
  );
  missing.add("majorHoldersBreakdown.reportDate");
  missing.add("complete13FForm4History");
  result.majorHoldersBreakdown = { ...major, reportDate: null };
  return hasData || Object.keys(major).length > 0;
}

function sourceError(message: string, status?: number) {
  return new DataSourceError({
    source: "yahoo",
    message,
    status,
    guidance: "请确认标的、数据覆盖或网络状态，稍后重试 Yahoo Finance。",
  });
}

export interface YahooSummaryResult {
  ticker: string;
  sourceUrl: string;
  asOf: string;
  collectedAt: string;
  observedAt: null;
  quoteMarketTime: string | null;
  quoteType: string | null;
  quoteCurrency: string | null;
  modules: Record<string, unknown>;
  units: Record<string, string>;
  coverage: { complete: null; missing: string[] };
}

/** A verified response with no usable research values still carries coverage diagnostics. */
export class YahooSummaryNoDataError extends DataSourceError {
  constructor(
    readonly coverage: YahooSummaryResult["coverage"],
    readonly analystCounts: Record<string, number>,
  ) {
    super({
      source: "yahoo",
      message: "Yahoo Finance 未返回有效研究数据。",
      guidance: "请确认标的与数据覆盖，或选用其他数据源。",
    });
  }
}

export function yahooSummaryUrl(ticker: string, kind: YahooSummaryKind) {
  const path = kind === "profile" ? "profile" : kind === "ownership" ? "holders" : "analysis";
  return `https://finance.yahoo.com/quote/${encodeURIComponent(ticker)}/${path}/`;
}

export function yahooSummaryTitle(ticker: string, kind: YahooSummaryKind) {
  const label = kind === "profile" ? "Profile" : kind === "ownership" ? "Ownership" : "Estimates";
  return `Yahoo Finance ${label}: ${ticker}`;
}

function normalize(
  raw: unknown,
  ticker: string,
  kind: YahooSummaryKind,
  collectedAt: string,
  frozen = false,
): YahooSummaryResult {
  if (
    raw !== null &&
    raw !== undefined &&
    (typeof raw !== "object" || Object.getPrototypeOf(raw) !== Object.prototype)
  )
    throw sourceError("Yahoo Finance 响应格式异常。");
  const input = record(raw);
  const price = record(input.price);
  if (typeof price.symbol !== "string" || price.symbol.toUpperCase() !== ticker)
    throw sourceError(
      Object.keys(input).length
        ? "Yahoo Finance 返回的标的身份缺失或不匹配。"
        : "Yahoo Finance 未返回数据。",
    );
  const missing = new Set<string>();
  const result: Record<string, unknown> = {};
  const quoteCurrency = currency(price.currency);
  const type = quoteType(price.quoteType);
  const isFund = type === "ETF" || type === "MUTUALFUND";
  const marketTime = date(price.regularMarketTime);
  const quoteMarketTime = marketTime && marketTime <= collectedAt ? marketTime : null;
  if (!type) missing.add("price.quoteType");
  if (!quoteCurrency) missing.add("price.currency");
  if (!quoteMarketTime) missing.add("price.regularMarketTime");
  result.price = {
    symbol: ticker,
    quoteType: type,
    currency: quoteCurrency,
    regularMarketTime: quoteMarketTime,
  };
  let hasData = false;
  const analystCounts: Record<string, number> = {};
  if (kind === "profile") {
    const detail = fields(
      price,
      { marketCap: nonnegative, shortName: text, longName: text },
      "price",
      missing,
    );
    result.price = { ...record(result.price), ...detail };
    hasData = Object.keys(detail).length > 0;
    for (const [key, validators] of Object.entries(profileFields)) {
      const skipAbsent =
        !isFund && (key === "summaryDetail" || key === "defaultKeyStatistics")
          ? FUND_ONLY_PROFILE_FIELDS
          : undefined;
      const data = fields(input[key], validators, key, missing, skipAbsent);
      result[key] = data;
      hasData ||= Object.keys(data).some((k) => !["currency", "financialCurrency"].includes(k));
    }
    if (
      record(result.summaryDetail).currency &&
      quoteCurrency &&
      record(result.summaryDetail).currency !== quoteCurrency
    )
      missing.add("summaryDetail.currencyMismatch");
    missing.add("financialData.reportingPeriod");
    missing.add("defaultKeyStatistics.currency");
    if (
      record(result.defaultKeyStatistics).totalAssets !== undefined ||
      record(result.defaultKeyStatistics).yield !== undefined
    )
      missing.add("defaultKeyStatistics.fundReportingPeriod");
    if (
      record(result.summaryDetail).totalAssets !== undefined ||
      record(result.summaryDetail).yield !== undefined
    )
      missing.add("summaryDetail.fundReportingPeriod");
  } else if (kind === "ownership") {
    hasData = normalizeOwnership(input, result, collectedAt, missing);
  } else {
    const financial = fields(input.financialData, targets, "financialData", missing);
    if (financial.numberOfAnalystOpinions === 0) {
      analystCounts["financialData.numberOfAnalystOpinions"] = 0;
      clearFields(
        financial,
        Object.keys(targets).filter((key) => key !== "numberOfAnalystOpinions"),
        "financialData",
        missing,
      );
      missing.add("financialData.analystCoverage");
    }
    checkRange(
      financial,
      "targetLowPrice",
      "targetHighPrice",
      ["targetMeanPrice", "targetMedianPrice"],
      "financialData",
      missing,
    );
    result.financialData = financial;
    const trend = record(input.earningsTrend);
    const method = methodology(trend.defaultMethodology);
    if (!method) missing.add("earningsTrend.defaultMethodology");
    const forecastDates = validForecastDates(trend.trend, collectedAt, missing);
    let hasForecastData = false;
    const forecast = rows(trend.trend, forecastPeriods, "earningsTrend", missing, (row, path) => {
      const endDate = typeof row.period === "string" ? forecastDates.get(row.period) : undefined;
      if (!endDate) return null;
      const data: Record<string, unknown> = {};
      for (const [key, validators] of Object.entries(estimates)) {
        const values = fields(row[key], validators, `${path}.${key}`, missing);
        if (
          (key === "earningsEstimate" || key === "revenueEstimate") &&
          values.numberOfAnalysts === 0
        ) {
          analystCounts[`${path}.${key}.numberOfAnalysts`] = 0;
          clearFields(values, ["avg", "low", "high", "growth"], `${path}.${key}`, missing);
          missing.add(`${path}.${key}.analystCoverage`);
        }
        if (key === "earningsEstimate" || key === "revenueEstimate")
          checkRange(values, "low", "high", ["avg"], `${path}.${key}`, missing);
        data[key] = values;
      }
      if (record(data.earningsEstimate).numberOfAnalysts === 0) {
        for (const key of ["epsTrend", "epsRevisions"]) {
          clearFields(
            record(data[key]),
            Object.keys(estimates[key] ?? {}).filter((field) => !field.endsWith("Currency")),
            `${path}.${key}`,
            missing,
          );
        }
      }
      const hasValues = Object.entries(data).some(([key, m]) =>
        Object.entries(record(m)).some(
          ([field, v]) =>
            typeof v === "number" &&
            !["yearAgoEps", "yearAgoRevenue"].includes(field) &&
            (key === "epsRevisions" || field === "numberOfAnalysts" ? v > 0 : true),
        ),
      );
      hasForecastData ||= hasValues;
      const hasExplicitZero = ["earningsEstimate", "revenueEstimate"].some(
        (key) => record(data[key]).numberOfAnalysts === 0,
      );
      return hasValues || hasExplicitZero ? { endDate, ...data } : null;
    });
    result.earningsTrend = { defaultMethodology: method, trend: forecast };
    const recs = rows(
      record(input.recommendationTrend).trend,
      recommendationPeriods,
      "recommendationTrend",
      missing,
      (row, path) => fields(row, recommendations, path, missing),
    );
    result.recommendationTrend = { trend: recs };
    const history = record(input.earningsHistory);
    const historyMethod = methodology(history.defaultMethodology);
    if (!historyMethod) missing.add("earningsHistory.defaultMethodology");
    const surprises = rows(
      history.history,
      historyPeriods,
      "earningsHistory",
      missing,
      (row, path) => {
        const quarter = date(row.quarter);
        if (!quarter || quarter.slice(0, 10) > collectedAt.slice(0, 10)) {
          missing.add(`${path}.quarter`);
          return null;
        }
        const values = fields(row, historyFields, path, missing);
        return Object.values(values).some((v) => typeof v === "number")
          ? { quarter, ...values }
          : null;
      },
    );
    result.earningsHistory = { defaultMethodology: historyMethod, history: surprises };
    const calendar = record(record(input.calendarEvents).earnings);
    const calendarData = fields(calendar, calendarFields, "calendarEvents.earnings", missing);
    checkRange(
      calendarData,
      "earningsLow",
      "earningsHigh",
      ["earningsAverage"],
      "calendarEvents.earnings",
      missing,
    );
    checkRange(
      calendarData,
      "revenueLow",
      "revenueHigh",
      ["revenueAverage"],
      "calendarEvents.earnings",
      missing,
    );
    const earningsDate = dates(
      calendar.earningsDate,
      "calendarEvents.earnings.earningsDate",
      missing,
    );
    const earningsCallDate = dates(
      calendar.earningsCallDate,
      "calendarEvents.earnings.earningsCallDate",
      missing,
    );
    const calendarConsensus = Object.keys(calendarData).some((k) => /^(earnings|revenue)/.test(k));
    if (calendarConsensus) {
      missing.add("calendarEvents.earnings.currencyAndFiscalPeriod");
      missing.add("calendarEvents.earnings.numberOfAnalysts");
    }
    result.calendarEvents = { earnings: { ...calendarData, earningsDate, earningsCallDate } };
    const analystData =
      Object.values(financial).some((v) => typeof v === "number" && v !== 0) ||
      typeof financial.recommendationKey === "string" ||
      hasForecastData ||
      recs.some((row) => Object.values(row).some((v) => typeof v === "number" && v > 0)) ||
      surprises.length > 0 ||
      calendarConsensus;
    if (!analystData) missing.add("analystCoverage");
    if (Object.keys(financial).some((key) => key.startsWith("target")))
      missing.add("financialData.targetHorizon");
    hasData = analystData || earningsDate.length > 0 || earningsCallDate.length > 0;
  }
  if (!hasData && !frozen)
    throw new YahooSummaryNoDataError({ complete: null, missing: [...missing] }, analystCounts);
  return {
    ticker,
    sourceUrl: yahooSummaryUrl(ticker, kind),
    asOf: collectedAt,
    collectedAt,
    observedAt: null,
    quoteType: type,
    quoteCurrency,
    quoteMarketTime,
    modules: result,
    units:
      kind === "profile"
        ? {
            money:
              "unscaled provider values; price currency for price, summaryDetail.currency for summaryDetail, financialCurrency for financialData; defaultKeyStatistics monetary currency unspecified",
            ratios: "multiples",
            marginsGrowthDividendYield: "fraction",
            fundYield: "fraction; fund reporting period unspecified",
            debtToEquity: "percent",
            shares: "shares",
          }
        : kind === "ownership"
          ? {
              positionAndShares: "shares",
              value: "unscaled provider monetary value; currency unspecified",
              percentHeldAndChange: "fraction",
              institutionsCount: "count",
              reportDate: "provider holding report date; major holders snapshot date unknown",
              startDate: "provider insider transaction date",
              history: "bounded provider rows; complete 13F/Form 4 history unavailable",
            }
          : {
              eps: "currency/share; explicit row currency when supplied",
              revenue: "explicit row currency when supplied",
              targetPrice: "quote currency/share; target horizon unspecified",
              growthAndSurprisePercent: "fraction",
              analystCounts: "count",
              recommendationMean: "1-5",
              calendarConsensus: "currency and fiscal period unknown",
            },
    coverage: { complete: null, missing: [...missing] },
  };
}

export async function fetchYahooSummary(
  ticker: string,
  kind: YahooSummaryKind,
  options: YahooSummaryOptions = {},
): Promise<YahooSummaryResult> {
  const normalizedTicker = summaryTicker(ticker);
  if (!normalizedTicker) throw sourceError("Yahoo Finance 标的代码无效。");
  const timeout = AbortSignal.timeout(15_000);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  let status: number | undefined;
  const client =
    options.client ??
    (() => {
      const yahoo = new YahooFinance({
        cookieJar: new ExtendedCookieJar(),
        versionCheck: false,
        logger: { info() {}, warn() {}, error() {}, debug() {}, dir() {} },
      });
      const client: NonNullable<YahooSummaryOptions["client"]> = {
        quoteSummary: (ticker, query, options) => yahoo.quoteSummary(ticker, query, options),
      };
      return client;
    })();
  let raw: unknown;
  try {
    signal.throwIfAborted();
    raw = await client.quoteSummary(
      normalizedTicker,
      { modules: modules[kind], formatted: false },
      {
        validateResult: false,
        fetchOptions: { signal },
        fetch: async (input, init) => {
          const response = await fetch(input, init);
          if (!response.ok && response.status >= 400) {
            status = response.status;
            throw sourceError("Yahoo Finance 上游 HTTP 请求失败。", status);
          }
          if (String(input).includes("/v10/finance/quoteSummary/")) {
            const rawResponse = await response.clone().json();
            validateRawYahooSummaryPayload(unwrapYahooSummaryResponse(rawResponse), kind);
          }
          return response;
        },
      },
    );
    validateRawYahooSummaryPayload(raw, kind);
  } catch (error) {
    if (error instanceof DataSourceError) throw error;
    const e = error as {
      status?: unknown;
      statusCode?: unknown;
      code?: unknown;
      name?: unknown;
    } | null;
    status ??= [e?.status, e?.statusCode, e?.code].find(
      (v): v is number => typeof v === "number" && v >= 400 && v <= 599 && Number.isInteger(v),
    );
    const reason =
      signal.aborted || e?.name === "TimeoutError" || e?.name === "AbortError"
        ? "请求超时或取消"
        : status
          ? `上游 HTTP ${status}`
          : "上游请求失败或响应格式异常";
    throw sourceError(`Yahoo Finance ${reason}。`, status);
  }
  if (signal.aborted) throw sourceError("Yahoo Finance 请求超时或取消。");
  validateRawYahooSummaryPayload(raw, kind);
  return normalize(
    raw,
    normalizedTicker,
    kind,
    (options.now ?? (() => new Date()))().toISOString(),
  );
}

/** Revalidate permitted values and omit untrusted vendor prose from public evidence views. */
export function projectYahooSummary(
  payload: unknown,
  kind: YahooSummaryKind,
  title: string,
  url: string | null | undefined,
  asOf: string,
): YahooSummaryResult | null {
  const input = record(payload);
  const ticker = summaryTicker(input.ticker);
  const collectedAt = date(input.collectedAt);
  if (
    !ticker ||
    input.ticker !== ticker ||
    !collectedAt ||
    input.asOf !== collectedAt ||
    asOf !== collectedAt ||
    url !== yahooSummaryUrl(ticker, kind) ||
    input.sourceUrl !== url ||
    title !== yahooSummaryTitle(ticker, kind)
  )
    return null;
  try {
    const checked = normalize(input.modules, ticker, kind, collectedAt, true);
    // The original missing list may include rejected rows and invalid values absent from modules.
    // Keep only bounded, known diagnostic paths; all labels originate from static definitions.
    const originalGaps = record(input.coverage).missing;
    if (Array.isArray(originalGaps)) {
      const known = new Set(checked.coverage.missing);
      const diagnosticPaths = new Set<string>();
      for (const period of forecastPeriods) {
        const path = ["earningsTrend", period].join(".");
        diagnosticPaths.add([path, "endDate"].join("."));
        for (const [module, validators] of Object.entries(estimates)) {
          for (const field of Object.keys(validators))
            diagnosticPaths.add([path, module, field].join("."));
        }
      }
      for (const period of historyPeriods) {
        for (const field of ["quarter", ...Object.keys(historyFields)])
          diagnosticPaths.add(["earningsHistory", period, field].join("."));
      }
      for (const period of recommendationPeriods) {
        for (const field of Object.keys(recommendations))
          diagnosticPaths.add(["recommendationTrend", period, field].join("."));
      }
      for (const key of originalGaps.slice(0, 300)) {
        if (
          typeof key === "string" &&
          (known.has(key) ||
            (kind === "estimates" && diagnosticPaths.has(key)) ||
            /^(?:earningsTrend|recommendationTrend|earningsHistory)[.](?:limit|invalidPeriod)$/.test(
              key,
            ))
        )
          known.add(key);
      }
      checked.coverage.missing = [...known];
    }
    for (const module of ["price", "assetProfile", "summaryProfile"]) {
      const data = record(checked.modules[module]);
      for (const key of [
        "shortName",
        "longName",
        "sector",
        "industry",
        "country",
        "longBusinessSummary",
      ])
        delete data[key];
    }
    if (kind === "ownership") {
      for (const [module, key] of [
        ["institutionOwnership", "ownershipList"],
        ["fundOwnership", "ownershipList"],
        ["insiderTransactions", "transactions"],
      ] as const) {
        const rows = record(checked.modules[module])[key];
        if (Array.isArray(rows)) {
          for (const row of rows) {
            const data = record(row);
            for (const field of ["organization", "filerName", "filerRelation", "transactionText"])
              delete data[field];
          }
        }
      }
      const diagnostics = Array.isArray(originalGaps)
        ? originalGaps
            .slice(0, 1000)
            .filter(
              (key): key is string =>
                typeof key === "string" &&
                /^(?:(?:institutionOwnership|fundOwnership)\.ownershipList|insiderTransactions\.transactions)(?:\.limit|\[(?:[0-9]|[12][0-9])\](?:\.(?:organization|reportDate|position|value|pctHeld|pctChange|filerName|filerRelation|transactionText|startDate|shares|ownership))?)?$/.test(
                  key,
                ),
            )
        : [];
      checked.coverage.missing = [...new Set([...checked.coverage.missing, ...diagnostics])];
    }
    return checked;
  } catch {
    return null;
  }
}

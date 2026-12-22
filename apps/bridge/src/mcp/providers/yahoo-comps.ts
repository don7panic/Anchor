import { DataSourceError } from "./data-source-error.js";
import {
  type YahooSummaryOptions,
  type YahooSummaryResult,
  fetchYahooSummary,
  projectYahooSummary,
  summaryTicker,
  yahooSummaryTitle,
  yahooSummaryUrl,
} from "./yahoo-summary.js";

const metrics = [
  {
    key: "trailingPE",
    module: "summaryDetail",
    basis: "trailing P/E",
    denominator: ["defaultKeyStatistics", "trailingEps"],
  },
  {
    key: "forwardPE",
    module: "summaryDetail",
    basis: "provider forward P/E; forecast horizon and methodology unspecified",
    denominator: ["defaultKeyStatistics", "forwardEps"],
  },
  {
    key: "priceToSalesTrailing12Months",
    module: "summaryDetail",
    basis: "trailing 12 months P/S",
    denominator: ["financialData", "totalRevenue"],
  },
  {
    key: "priceToBook",
    module: "defaultKeyStatistics",
    basis: "provider P/B; book reporting period unspecified",
    denominator: ["defaultKeyStatistics", "bookValue"],
  },
  {
    key: "enterpriseToRevenue",
    module: "defaultKeyStatistics",
    basis: "provider EV/revenue; denominator period unspecified",
    denominator: ["financialData", "totalRevenue"],
  },
  {
    key: "enterpriseToEbitda",
    module: "defaultKeyStatistics",
    basis: "provider EV/EBITDA; denominator period unspecified",
    denominator: ["financialData", "ebitda"],
  },
] as const;

type Metric = (typeof metrics)[number];
const failures = [
  "unavailable",
  "timeoutOrCancelled",
  "httpError",
  "noData",
  "identityMismatch",
  "invalidResponse",
] as const;
type Failure = (typeof failures)[number];
type Sample = {
  ticker: string;
  profile: YahooSummaryResult | null;
  failure: Failure | null;
  httpStatus: number | null;
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype
    ? (value as Record<string, unknown>)
    : {};
}

export function compsRequest(target: unknown, peers: unknown) {
  const ticker = summaryTicker(target);
  if (!ticker || !Array.isArray(peers) || peers.length < 3 || peers.length > 8) return null;
  const normalized = peers.map(summaryTicker);
  if (normalized.some((peer) => peer === null)) return null;
  const unique = [
    ...new Set(normalized.flatMap((peer) => (peer && peer !== ticker ? [peer] : []))),
  ];
  if (unique.length < 3) return null;
  return { ticker, peers: unique, excludedDuplicates: peers.length - unique.length };
}
type Request = NonNullable<ReturnType<typeof compsRequest>>;

// Keep just the provider fields used by the calculation, plus identity and period metadata.
function valuationProfile(profile: YahooSummaryResult): YahooSummaryResult {
  const modules: Record<string, unknown> = {};
  const missing = new Set(["observedAt", "exactMultipleReportingPeriodsAndMethodology"]);
  for (const [module, keys] of Object.entries({
    price: ["symbol", "currency", "quoteType", "regularMarketTime"],
    summaryDetail: ["currency", "trailingPE", "forwardPE", "priceToSalesTrailing12Months"],
    defaultKeyStatistics: [
      "priceToBook",
      "enterpriseToRevenue",
      "enterpriseToEbitda",
      "enterpriseValue",
      "trailingEps",
      "forwardEps",
      "bookValue",
      "lastFiscalYearEnd",
      "mostRecentQuarter",
      "nextFiscalYearEnd",
    ],
    financialData: ["financialCurrency", "totalRevenue", "ebitda"],
  })) {
    const data = record(profile.modules[module]);
    const selected: Record<string, unknown> = {};
    for (const key of keys) {
      const value = data[key];
      const futureReport =
        (key === "mostRecentQuarter" || key === "lastFiscalYearEnd") &&
        typeof value === "string" &&
        value.slice(0, 10) > profile.collectedAt.slice(0, 10);
      if (value === undefined || value === null || futureReport) missing.add(`${module}.${key}`);
      else selected[key] = value;
    }
    modules[module] = selected;
  }
  return { ...profile, modules, coverage: { complete: null, missing: [...missing] } };
}

function sampleCurrency(profile: YahooSummaryResult) {
  const currency = profile.quoteCurrency;
  return currency &&
    record(profile.modules.summaryDetail).currency === currency &&
    record(profile.modules.financialData).financialCurrency === currency
    ? currency
    : null;
}

function value(sample: Sample, metric: Metric, currency: string | null) {
  const profile = sample.profile;
  if (!profile) return { value: null, exclusion: sample.failure ?? "unavailable" };
  if (profile.quoteType !== "EQUITY") return { value: null, exclusion: "notEquity" };
  const ownCurrency = sampleCurrency(profile);
  if (!ownCurrency) return { value: null, exclusion: "currencyUnknownOrInconsistent" };
  if (!currency || ownCurrency !== currency)
    return { value: null, exclusion: "targetCurrencyMismatchOrUnknown" };
  const raw = record(profile.modules[metric.module])[metric.key];
  if (typeof raw !== "number") return { value: null, exclusion: "missingMultiple" };
  const [module, key] = metric.denominator;
  const denominator = record(profile.modules[module])[key];
  const enterpriseValue = record(profile.modules.defaultKeyStatistics).enterpriseValue;
  if (
    raw < 1e-8 ||
    raw > 1e6 ||
    (typeof denominator === "number" && denominator <= 0) ||
    (metric.key.startsWith("enterpriseTo") &&
      typeof enterpriseValue === "number" &&
      enterpriseValue <= 0)
  ) {
    return { value: null, exclusion: "nonMeaningfulMultiple" };
  }
  return { value: raw, exclusion: null };
}

function calculate(request: Request, samples: Sample[], collectedAt: string) {
  const target = samples[0];
  if (!target) throw new Error("Missing target sample");
  const currency = target.profile ? sampleCurrency(target.profile) : null;
  const missing: string[] = ["observedAt", "exactMultipleReportingPeriodsAndMethodology"];
  if (request.excludedDuplicates) missing.push("duplicateOrTargetPeersExcluded");
  for (const sample of samples) {
    if (!sample.profile) missing.push(`${sample.ticker}.${sample.failure}`);
    else
      for (const field of sample.profile.coverage.missing) {
        if (!missing.includes(field)) missing.push(`${sample.ticker}.${field}`);
      }
  }
  const results = metrics.map((metric) => {
    const targetValue = value(target, metric, currency);
    const peers = samples
      .slice(1)
      .map((sample) => ({ ticker: sample.ticker, ...value(sample, metric, currency) }));
    const values = peers
      .flatMap((peer) => (peer.value === null ? [] : [peer.value]))
      .sort((a, b) => a - b);
    const count = values.length;
    const lower = values[Math.floor((count - 1) / 2)];
    const upper = values[Math.floor(count / 2)];
    const median = lower !== undefined && upper !== undefined ? lower / 2 + upper / 2 : null;
    const premium =
      targetValue.value !== null && median !== null ? (targetValue.value / median - 1) * 100 : null;
    for (const item of [{ ticker: request.ticker, ...targetValue }, ...peers]) {
      if (item.exclusion) missing.push(`${item.ticker}.${metric.key}.${item.exclusion}`);
    }
    if (!count) missing.push(`${metric.key}.noValidPeers`);
    return {
      metric: metric.key,
      sourceField: `${metric.module}.${metric.key}`,
      basis: metric.basis,
      unit: "multiple",
      target: targetValue,
      peers,
      validPeerCount: count,
      median,
      min: values[0] ?? null,
      max: values.at(-1) ?? null,
      targetPremiumPct: premium !== null && Number.isFinite(premium) ? premium : null,
    };
  });
  return {
    ticker: request.ticker,
    peers: request.peers,
    excludedDuplicates: request.excludedDuplicates,
    sourceUrl: yahooSummaryUrl(request.ticker, "profile"),
    asOf: collectedAt,
    collectedAt,
    observedAt: null,
    comparisonCurrency: currency,
    units: {
      multiples: "x",
      targetPremiumPct: "percent",
      currency:
        "same known quote, summaryDetail and financialData currency; defaultKeyStatistics monetary currency unspecified",
    },
    samples,
    metrics: results,
    coverage: { complete: null, missing },
  };
}

export function yahooCompsTitle(ticker: string) {
  return `Yahoo Finance Comps: ${ticker}`;
}

export async function fetchYahooComps(request: Request, options: YahooSummaryOptions = {}) {
  const timeout = AbortSignal.timeout(15_000);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  const samples = await Promise.all(
    [request.ticker, ...request.peers].map(async (ticker): Promise<Sample> => {
      try {
        const profile = await fetchYahooSummary(ticker, "profile", { ...options, signal });
        return { ticker, profile: valuationProfile(profile), failure: null, httpStatus: null };
      } catch (error) {
        const status = error instanceof DataSourceError ? (error.status ?? null) : null;
        const failure =
          signal.aborted ||
          (error instanceof DataSourceError && error.message.includes("超时或取消"))
            ? "timeoutOrCancelled"
            : status
              ? "httpError"
              : error instanceof DataSourceError && error.message.includes("身份")
                ? "identityMismatch"
                : error instanceof DataSourceError && error.message.includes("未返回")
                  ? "noData"
                  : "invalidResponse";
        return { ticker, profile: null, failure, httpStatus: status };
      }
    }),
  );
  return calculate(request, samples, (options.now ?? (() => new Date()))().toISOString());
}

// Public views reconstruct statistics solely from validated, bounded provider snapshots.
export function projectYahooComps(
  payload: unknown,
  title: string,
  url: string | null | undefined,
  asOf: string,
) {
  const input = record(payload);
  const request = compsRequest(input.ticker, input.peers);
  const duplicates = input.excludedDuplicates;
  if (
    !request ||
    request.excludedDuplicates ||
    typeof duplicates !== "number" ||
    !Number.isInteger(duplicates) ||
    duplicates < 0 ||
    duplicates + request.peers.length > 8 ||
    input.ticker !== request.ticker ||
    title !== yahooCompsTitle(request.ticker) ||
    url !== yahooSummaryUrl(request.ticker, "profile") ||
    input.sourceUrl !== url ||
    input.asOf !== asOf ||
    input.collectedAt !== asOf ||
    !Number.isFinite(Date.parse(asOf)) ||
    new Date(asOf).toISOString() !== asOf ||
    !Array.isArray(input.samples) ||
    input.samples.length !== request.peers.length + 1
  )
    return null;
  const samples: Sample[] = [];
  for (const [index, ticker] of [request.ticker, ...request.peers].entries()) {
    const sample = record(input.samples[index]);
    if (sample.ticker !== ticker) return null;
    if (sample.profile === null) {
      const failure = failures.find((f) => f === sample.failure);
      const status = sample.httpStatus;
      if (
        !failure ||
        (status !== null &&
          (typeof status !== "number" || !Number.isInteger(status) || status < 400 || status > 599))
      )
        return null;
      samples.push({ ticker, profile: null, failure, httpStatus: status });
      continue;
    }
    const profile = record(sample.profile);
    if (
      profile.ticker !== ticker ||
      typeof profile.asOf !== "string" ||
      profile.asOf > asOf ||
      sample.failure !== null ||
      sample.httpStatus !== null
    )
      return null;
    const checked = projectYahooSummary(
      profile,
      "profile",
      yahooSummaryTitle(ticker, "profile"),
      yahooSummaryUrl(ticker, "profile"),
      profile.asOf,
    );
    if (!checked) return null;
    samples.push({ ticker, profile: valuationProfile(checked), failure: null, httpStatus: null });
  }
  if (!samples[0]?.profile) return null;
  return calculate({ ...request, excludedDuplicates: duplicates }, samples, asOf);
}

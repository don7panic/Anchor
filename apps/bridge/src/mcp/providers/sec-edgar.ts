import { CredentialsStore } from "../../config/credentials.js";
import { DataSourceError } from "./data-source-error.js";

export const SEC_TICKERS_URL = "https://www.sec.gov/files/company_tickers.json";
export const SEC_COMPANY_FACTS_URL_PREFIX = "https://data.sec.gov/api/xbrl/companyfacts/CIK";
export const DEFAULT_SEC_USER_AGENT = "AnchorFinanceResearch/1.0 (local-research-workbench)";
export const SEC_MIN_INTERVAL_MS = 125;
export const SEC_TIMEOUT_MS = 15_000;
export const SEC_MAX_RESPONSE_BYTES = 24 * 1024 * 1024;

export const SEC_STATEMENT_TYPES = [
  "income_statement",
  "balance_sheet",
  "cash_flow",
  "all",
] as const;
export type SecStatementType = (typeof SEC_STATEMENT_TYPES)[number];

export const SEC_PERIOD_TYPES = ["annual", "quarterly"] as const;
export type SecPeriodType = (typeof SEC_PERIOD_TYPES)[number];

export interface SecStatementsOptions {
  ticker: string;
  statement?: SecStatementType | undefined;
  period?: SecPeriodType | undefined;
  limit?: number | undefined;
  fetchImpl?: typeof fetch | undefined;
  userAgent?: string | undefined;
  minIntervalMs?: number | undefined;
  timeoutMs?: number | undefined;
  signal?: AbortSignal | undefined;
  now?: (() => string) | undefined;
}

export interface SecStatementPeriod {
  periodEnd: string;
  fiscalYear: number | null;
  fiscalPeriod: string | null;
  form: string;
  filed: string;
  accession: string;
  currency: string | null;
  unit: string | null;
  sourceUrl: string;
  metrics: Record<string, number | null>;
}

export interface SecStatementsResult {
  ticker: string;
  cik: string;
  entityName: string | null;
  statement: SecStatementType;
  period: SecPeriodType;
  periods: SecStatementPeriod[];
  sourceUrl: string;
  asOf: string;
  coverage: {
    source: "sec:edgar";
    standard: "us-gaap";
    requestedLimit: number;
    returnedPeriods: number;
    missingMetrics: string[];
  };
}

interface SecFactSpec {
  readonly key: string;
  readonly statement: Exclude<SecStatementType, "all">;
  readonly tags: readonly string[];
  readonly kind: "duration" | "instant";
  readonly perShare?: boolean;
}

const SEC_FACT_SPECS: readonly SecFactSpec[] = [
  // Income Statement
  {
    key: "revenue",
    statement: "income_statement",
    tags: [
      "RevenueFromContractWithCustomerExcludingAssessedTax",
      "Revenues",
      "SalesRevenueNet",
      "RevenueFromContractWithCustomerIncludingAssessedTax",
    ],
    kind: "duration",
  },
  {
    key: "grossProfit",
    statement: "income_statement",
    tags: ["GrossProfit"],
    kind: "duration",
  },
  {
    key: "operatingIncome",
    statement: "income_statement",
    tags: ["OperatingIncomeLoss"],
    kind: "duration",
  },
  {
    key: "netIncome",
    statement: "income_statement",
    tags: ["NetIncomeLoss", "ProfitLoss"],
    kind: "duration",
  },
  {
    key: "epsDiluted",
    statement: "income_statement",
    tags: ["EarningsPerShareDiluted"],
    kind: "duration",
    perShare: true,
  },
  // Balance Sheet
  {
    key: "totalAssets",
    statement: "balance_sheet",
    tags: ["Assets"],
    kind: "instant",
  },
  {
    key: "totalLiabilities",
    statement: "balance_sheet",
    tags: ["Liabilities"],
    kind: "instant",
  },
  {
    key: "stockholdersEquity",
    statement: "balance_sheet",
    tags: [
      "StockholdersEquity",
      "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest",
    ],
    kind: "instant",
  },
  {
    key: "cashAndEquivalents",
    statement: "balance_sheet",
    tags: [
      "CashAndCashEquivalentsAtCarryingValue",
      "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents",
    ],
    kind: "instant",
  },
  {
    key: "shortTermDebt",
    statement: "balance_sheet",
    tags: ["ShortTermBorrowings", "DebtCurrent", "LongTermDebtCurrent"],
    kind: "instant",
  },
  {
    key: "longTermDebt",
    statement: "balance_sheet",
    tags: ["LongTermDebtNoncurrent", "LongTermDebt"],
    kind: "instant",
  },
  // Cash Flow
  {
    key: "operatingCashFlow",
    statement: "cash_flow",
    tags: ["NetCashProvidedByUsedInOperatingActivities"],
    kind: "duration",
  },
  {
    key: "capex",
    statement: "cash_flow",
    tags: ["PaymentsToAcquirePropertyPlantAndEquipment"],
    kind: "duration",
  },
];

export const SEC_ALLOWED_METRIC_KEYS = new Set<string>([
  ...SEC_FACT_SPECS.map((spec) => spec.key),
  "freeCashFlow",
]);

const TICKER_RE = /^[A-Z][A-Z0-9.\-]{0,11}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY_UNIT_RE = /^[A-Z]{3}$/;
const PER_SHARE_UNIT_RE = /^([A-Z]{3})\/shares$/;

// Module-level rate limiter chain & ticker cache (24h TTL)
let lastSecRequestAtMs = 0;
let rateLimitChain: Promise<void> = Promise.resolve();

interface TickerCacheEntry {
  expiresAtMs: number;
  byTicker: Map<string, string>;
}
let tickerCache: TickerCacheEntry | null = null;
const TICKER_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export function resetSecEdgarStateForTest(): void {
  lastSecRequestAtMs = 0;
  rateLimitChain = Promise.resolve();
  tickerCache = null;
}

function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function daysBetween(startIso: string, endIso: string): number {
  return Math.round(
    (Date.parse(`${endIso}T00:00:00.000Z`) - Date.parse(`${startIso}T00:00:00.000Z`)) / 86_400_000,
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveSecUserAgent(explicit?: string): string {
  if (explicit !== undefined && explicit.trim().length > 0) {
    return explicit.trim();
  }
  const envUa = process.env.ANCHOR_SEC_USER_AGENT;
  if (envUa !== undefined && envUa.trim().length > 0) {
    return envUa.trim();
  }
  try {
    const stored = new CredentialsStore().getSecUserAgent();
    if (stored !== undefined && stored.trim().length > 0) {
      return stored.trim();
    }
  } catch {
    // Ignore unreadable credentials file and fall back to default UA.
  }
  return DEFAULT_SEC_USER_AGENT;
}

async function acquireSecRateLimitSlot(minIntervalMs: number): Promise<void> {
  if (minIntervalMs <= 0) return;
  const next = rateLimitChain.then(async () => {
    const now = Date.now();
    const waitMs = Math.max(0, lastSecRequestAtMs + minIntervalMs - now);
    if (waitMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
    }
    lastSecRequestAtMs = Date.now();
  });
  rateLimitChain = next.catch(() => {});
  await next;
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new DataSourceError({
        source: "sec:edgar",
        message: `SEC EDGAR response exceeds ${maxBytes} byte safety limit.`,
        guidance: "请缩小查询范围或稍后重试。",
      });
    }
  }
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new DataSourceError({
        source: "sec:edgar",
        message: `SEC EDGAR response exceeds ${maxBytes} byte safety limit.`,
        guidance: "请缩小查询范围或稍后重试。",
      });
    }
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new DataSourceError({
          source: "sec:edgar",
          message: `SEC EDGAR response exceeds ${maxBytes} byte safety limit.`,
          guidance: "请缩小查询范围或稍后重试。",
        });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

async function fetchSecJson(
  url: string,
  options: {
    fetchImpl: typeof fetch;
    userAgent: string;
    minIntervalMs: number;
    timeoutMs: number;
    signal?: AbortSignal | undefined;
  },
): Promise<unknown> {
  await acquireSecRateLimitSlot(options.minIntervalMs);

  const timeoutSignal = AbortSignal.timeout(options.timeoutMs);
  const signal =
    options.signal !== undefined ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;

  let response: Response;
  try {
    response = await options.fetchImpl(url, {
      method: "GET",
      redirect: "error",
      headers: {
        "User-Agent": options.userAgent,
        Accept: "application/json",
      },
      signal,
    });
  } catch (error) {
    if (error instanceof DataSourceError) throw error;
    const rawMsg = error instanceof Error ? error.message : String(error);
    throw new DataSourceError({
      source: "sec:edgar",
      message: `无法连接 SEC EDGAR 公开接口（${rawMsg}）。`,
      guidance:
        "当前网络环境可能无法直连 data.sec.gov，已自动记录为数据缺口并继续分析；如需稳定美股财报，请配置 Longbridge 数据源或检查网络代理。",
      cause: error,
    });
  }

  if (!response.ok) {
    throw new DataSourceError({
      source: "sec:edgar",
      status: response.status,
      message: `SEC EDGAR 请求返回 HTTP ${response.status}。`,
      guidance:
        response.status === 403 || response.status === 429
          ? "SEC EDGAR 触发访问限频或拒绝，可在 ~/.anchor/credentials.json 配置 sec.userAgent 后稍后重试。"
          : "SEC EDGAR 暂不可用，请结合行情/画像继续分析或配置 Longbridge 数据源。",
    });
  }

  const rawText = await readBoundedText(response, SEC_MAX_RESPONSE_BYTES);
  try {
    return JSON.parse(rawText);
  } catch (error) {
    throw new DataSourceError({
      source: "sec:edgar",
      message: "SEC EDGAR 返回了无法解析的 JSON 数据。",
      guidance: "请稍后重试或改用其他数据源。",
      cause: error,
    });
  }
}

async function resolveTickerToCik(
  normalizedTicker: string,
  fetchOpts: {
    fetchImpl: typeof fetch;
    userAgent: string;
    minIntervalMs: number;
    timeoutMs: number;
    signal?: AbortSignal | undefined;
    useCache: boolean;
  },
): Promise<string> {
  const nowMs = Date.now();
  let map: Map<string, string> | undefined;
  if (fetchOpts.useCache && tickerCache !== null && tickerCache.expiresAtMs > nowMs) {
    map = tickerCache.byTicker;
  } else {
    const raw = await fetchSecJson(SEC_TICKERS_URL, fetchOpts);
    if (!isPlainRecord(raw)) {
      throw new DataSourceError({
        source: "sec:edgar",
        message: "SEC EDGAR company_tickers.json 格式异常。",
        guidance: "请稍后重试。",
      });
    }
    const built = new Map<string, string>();
    for (const entry of Object.values(raw)) {
      if (!isPlainRecord(entry)) continue;
      const ticker = typeof entry.ticker === "string" ? entry.ticker.trim().toUpperCase() : "";
      const cikNum = entry.cik_str;
      if (
        ticker.length > 0 &&
        (typeof cikNum === "number" || typeof cikNum === "string") &&
        /^\d{1,10}$/.test(String(cikNum).trim())
      ) {
        built.set(ticker, String(cikNum).trim().padStart(10, "0"));
      }
    }
    map = built;
    if (fetchOpts.useCache) {
      tickerCache = { expiresAtMs: nowMs + TICKER_CACHE_TTL_MS, byTicker: built };
    }
  }

  const direct =
    map.get(normalizedTicker) ??
    map.get(normalizedTicker.replace(/\./g, "-")) ??
    map.get(normalizedTicker.replace(/-/g, "."));
  if (!direct) {
    throw new DataSourceError({
      source: "sec:edgar",
      message: `未在 SEC EDGAR 找到标的 ${normalizedTicker} 对应的 CIK（仅覆盖美股 SEC 申报主体）。`,
      guidance: "非美股标的（如港股/A 股）请使用 Longbridge 数据源，或确认美股代码拼写。",
    });
  }
  return direct;
}

interface ExtractedFact {
  value: number;
  periodEnd: string;
  fiscalYear: number | null;
  fiscalPeriod: string | null;
  form: string;
  filed: string;
  accession: string;
  currency: string | null;
  unit: string;
  tagPriority: number;
}

function isMatchingForm(form: unknown, period: SecPeriodType): form is string {
  if (typeof form !== "string") return false;
  if (period === "annual") return form === "10-K" || form === "10-K/A";
  return form === "10-Q" || form === "10-Q/A";
}

function parseFactUnit(
  unitKey: string,
  perShare: boolean,
): { currency: string | null; unit: string } | undefined {
  if (perShare) {
    const match = PER_SHARE_UNIT_RE.exec(unitKey);
    if (!match?.[1]) return undefined;
    return { currency: match[1], unit: unitKey };
  }
  if (CURRENCY_UNIT_RE.test(unitKey)) {
    return { currency: unitKey, unit: unitKey };
  }
  return undefined;
}

function extractFactsForSpec(
  usGaap: Record<string, unknown>,
  spec: SecFactSpec,
  period: SecPeriodType,
): Map<string, ExtractedFact> {
  const bestByPeriodEnd = new Map<string, ExtractedFact>();

  for (let tagIndex = 0; tagIndex < spec.tags.length; tagIndex++) {
    const tag = spec.tags[tagIndex];
    if (!tag) continue;
    const tagNode = usGaap[tag];
    if (!isPlainRecord(tagNode)) continue;
    const unitsNode = tagNode.units;
    if (!isPlainRecord(unitsNode)) continue;

    for (const [unitKey, entries] of Object.entries(unitsNode)) {
      const parsedUnit = parseFactUnit(unitKey, Boolean(spec.perShare));
      if (!parsedUnit || !Array.isArray(entries)) continue;

      for (const item of entries) {
        if (!isPlainRecord(item)) continue;
        if (!isMatchingForm(item.form, period)) continue;
        const end = item.end;
        const filed = item.filed;
        const accn = item.accn;
        const val = item.val;
        if (
          !isValidIsoDate(end) ||
          !isValidIsoDate(filed) ||
          typeof accn !== "string" ||
          accn.trim().length === 0 ||
          typeof val !== "number" ||
          !Number.isFinite(val)
        ) {
          continue;
        }

        if (spec.kind === "duration") {
          const start = item.start;
          if (!isValidIsoDate(start)) continue;
          const duration = daysBetween(start, end);
          if (period === "annual" && (duration < 300 || duration > 400)) continue;
          if (period === "quarterly" && (duration < 60 || duration > 120)) continue;
        }

        const fy =
          typeof item.fy === "number" &&
          Number.isInteger(item.fy) &&
          item.fy >= 1900 &&
          item.fy <= 9999
            ? item.fy
            : null;
        const fp =
          typeof item.fp === "string" && /^(?:FY|Q[1-4])$/.test(item.fp.trim())
            ? item.fp.trim()
            : null;

        const candidate: ExtractedFact = {
          value: val,
          periodEnd: end,
          fiscalYear: fy,
          fiscalPeriod: fp,
          form: item.form,
          filed,
          accession: accn.trim(),
          currency: parsedUnit.currency,
          unit: parsedUnit.unit,
          tagPriority: tagIndex,
        };

        const existing = bestByPeriodEnd.get(end);
        if (
          existing === undefined ||
          candidate.filed > existing.filed ||
          (candidate.filed === existing.filed && candidate.tagPriority < existing.tagPriority)
        ) {
          bestByPeriodEnd.set(end, candidate);
        }
      }
    }
  }

  return bestByPeriodEnd;
}

export async function fetchSecStatements(
  options: SecStatementsOptions,
): Promise<SecStatementsResult> {
  const ticker = options.ticker.trim().toUpperCase();
  if (!TICKER_RE.test(ticker)) {
    throw new DataSourceError({
      source: "sec:edgar",
      message: `无效的美股代码 "${options.ticker}"。`,
      guidance: "请提供标准美股 ticker（例如 AAPL、MSFT、NVDA）。",
    });
  }

  const statement: SecStatementType = options.statement ?? "all";
  const period: SecPeriodType = options.period ?? "annual";
  const limit = Math.min(3, Math.max(1, Math.trunc(options.limit ?? 3)));
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const userAgent = resolveSecUserAgent(options.userAgent);
  const minIntervalMs = options.minIntervalMs ?? SEC_MIN_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? SEC_TIMEOUT_MS;
  const asOf = options.now?.() ?? new Date().toISOString();

  const fetchOpts = {
    fetchImpl,
    userAgent,
    minIntervalMs,
    timeoutMs,
    signal: options.signal,
    useCache: options.fetchImpl === undefined,
  };

  const cik = await resolveTickerToCik(ticker, fetchOpts);
  const sourceUrl = `${SEC_COMPANY_FACTS_URL_PREFIX}${cik}.json`;
  const rawFacts = await fetchSecJson(sourceUrl, fetchOpts);

  if (!isPlainRecord(rawFacts)) {
    throw new DataSourceError({
      source: "sec:edgar",
      message: `SEC EDGAR Company Facts (${ticker}) 格式异常。`,
      guidance: "请稍后重试。",
    });
  }

  if (rawFacts.cik !== undefined) {
    const returnedCik = String(rawFacts.cik).trim().padStart(10, "0");
    if (returnedCik !== cik) {
      throw new DataSourceError({
        source: "sec:edgar",
        message: `SEC EDGAR 返回 CIK (${returnedCik}) 与请求 CIK (${cik}) 不一致。`,
        guidance: "已拒绝不一致响应以防止跨公司数据污染。",
      });
    }
  }

  const entityName =
    typeof rawFacts.entityName === "string" && rawFacts.entityName.trim().length > 0
      ? rawFacts.entityName.trim().slice(0, 200)
      : null;

  const factsNode = isPlainRecord(rawFacts.facts) ? rawFacts.facts : undefined;
  const usGaap = factsNode && isPlainRecord(factsNode["us-gaap"]) ? factsNode["us-gaap"] : {};

  const activeSpecs =
    statement === "all"
      ? SEC_FACT_SPECS
      : SEC_FACT_SPECS.filter((spec) => spec.statement === statement);

  const factsByKey = new Map<string, Map<string, ExtractedFact>>();
  const allPeriodEnds = new Set<string>();
  for (const spec of activeSpecs) {
    const extracted = extractFactsForSpec(usGaap, spec, period);
    factsByKey.set(spec.key, extracted);
    for (const periodEnd of extracted.keys()) {
      allPeriodEnds.add(periodEnd);
    }
  }

  const sortedEnds = [...allPeriodEnds].sort((a, b) => b.localeCompare(a)).slice(0, limit);

  const includeFcf = statement === "all" || statement === "cash_flow";
  const expectedKeys = [
    ...activeSpecs.map((spec) => spec.key),
    ...(includeFcf ? ["freeCashFlow"] : []),
  ];

  const periods: SecStatementPeriod[] = [];
  for (const periodEnd of sortedEnds) {
    const metrics: Record<string, number | null> = {};
    let anchorFact: ExtractedFact | undefined;
    let anchorIsPerShare = true;

    for (const spec of activeSpecs) {
      const fact = factsByKey.get(spec.key)?.get(periodEnd);
      metrics[spec.key] = fact ? fact.value : null;
      if (!fact) continue;
      const isPerShare = Boolean(spec.perShare);
      if (
        !anchorFact ||
        (anchorIsPerShare && !isPerShare) ||
        (anchorIsPerShare === isPerShare && fact.filed > anchorFact.filed)
      ) {
        anchorFact = fact;
        anchorIsPerShare = isPerShare;
      }
    }

    if (includeFcf) {
      const cfoFact = factsByKey.get("operatingCashFlow")?.get(periodEnd);
      const capexFact = factsByKey.get("capex")?.get(periodEnd);
      if (
        cfoFact &&
        capexFact &&
        cfoFact.accession === capexFact.accession &&
        cfoFact.currency !== null &&
        cfoFact.currency === capexFact.currency
      ) {
        metrics.freeCashFlow = Number((cfoFact.value - Math.abs(capexFact.value)).toFixed(4));
      } else {
        metrics.freeCashFlow = null;
      }
    }

    if (!anchorFact) continue;

    periods.push({
      periodEnd,
      fiscalYear: anchorFact.fiscalYear,
      fiscalPeriod: anchorFact.fiscalPeriod,
      form: anchorFact.form,
      filed: anchorFact.filed,
      accession: anchorFact.accession,
      currency: anchorFact.currency,
      unit: anchorFact.currency ?? anchorFact.unit,
      sourceUrl,
      metrics,
    });
  }

  const missingMetrics = expectedKeys.filter((key) =>
    periods.every((item) => item.metrics[key] === null || item.metrics[key] === undefined),
  );

  return {
    ticker,
    cik,
    entityName,
    statement,
    period,
    periods,
    sourceUrl,
    asOf,
    coverage: {
      source: "sec:edgar",
      standard: "us-gaap",
      requestedLimit: limit,
      returnedPeriods: periods.length,
      missingMetrics,
    },
  };
}

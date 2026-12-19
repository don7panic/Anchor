import type { NormalizedErrorCode } from "@anchor/shared";

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface DataSourceErrorOptions {
  source: string;
  message: string;
  guidance: string;
  status?: number | undefined;
  cause?: unknown;
}

export class DataSourceError extends Error {
  readonly code: NormalizedErrorCode = "DATA_SOURCE_ERROR";
  readonly source: string;
  readonly guidance: string;
  readonly status?: number | undefined;

  constructor(options: DataSourceErrorOptions) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "DataSourceError";
    this.source = options.source;
    this.guidance = options.guidance;
    this.status = options.status;
  }
}

export interface SecRateLimiterOptions {
  maxPerWindow?: number | undefined;
  windowMs?: number | undefined;
  now?: (() => number) | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
}

/**
 * Sliding-window token bucket rate limiter ensuring at most `maxPerWindow`
 * acquisitions occur within any continuous `windowMs` interval (default: 8 req / 1000ms).
 */
export class SecRateLimiter {
  private readonly maxPerWindow: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly timestamps: number[] = [];
  private tail: Promise<void> = Promise.resolve();

  constructor(options: SecRateLimiterOptions = {}) {
    this.maxPerWindow = options.maxPerWindow ?? 8;
    this.windowMs = options.windowMs ?? 1000;
    this.now = options.now ?? (() => Date.now());
    this.sleep =
      options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  }

  async acquire(): Promise<void> {
    const prev = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });

    await prev;
    try {
      while (true) {
        const current = this.now();
        while (
          this.timestamps.length > 0 &&
          current - (this.timestamps[0] as number) > this.windowMs
        ) {
          this.timestamps.shift();
        }

        if (this.timestamps.length < this.maxPerWindow) {
          this.timestamps.push(current);
          return;
        }

        const oldest = this.timestamps[0] as number;
        const waitMs = Math.max(1, oldest + this.windowMs + 1 - current);
        await this.sleep(waitMs);
      }
    } finally {
      release();
    }
  }
}

interface TickerEntry {
  cik: string;
  title: string | null;
}

export type SecTickerCache = Map<string, TickerEntry>;

export interface SecRequestOptions {
  userAgent?: string | null | undefined;
  fetchImpl?: FetchLike | undefined;
  rateLimiter?: SecRateLimiter | undefined;
  tickerCache?: SecTickerCache | undefined;
  now?: (() => Date) | undefined;
}

export interface SecFilingsOptions extends SecRequestOptions {
  forms?: readonly string[] | undefined;
  limit?: number | undefined;
}

export interface SecFactMetric {
  value: number;
  unit: string;
  tag: string;
  label: string | null;
  form: string | null;
  fy: number | null;
  fp: string | null;
  start: string | null;
  end: string | null;
  filed: string | null;
  accessionNumber: string | null;
  sourceUrl: string;
}

export interface SecCompanyFactsResult {
  cik: string;
  ticker: string | null;
  entityName: string | null;
  metrics: {
    revenue: SecFactMetric | null;
    netIncome: SecFactMetric | null;
    operatingCashFlow: SecFactMetric | null;
    capex: SecFactMetric | null;
    totalDebt: SecFactMetric | null;
    cash: SecFactMetric | null;
  };
  asOf: string;
  sourceUrl: string;
  apiUrl: string;
}

export interface SecFilingItem {
  accessionNumber: string;
  form: string;
  filingDate: string;
  reportDate: string | null;
  primaryDocument: string | null;
  description: string | null;
  url: string;
}

export interface SecFilingsResult {
  cik: string;
  ticker: string | null;
  entityName: string | null;
  filings: SecFilingItem[];
  asOf: string;
  sourceUrl: string;
  apiUrl: string;
}

const SEC_TICKERS_URL = "https://www.sec.gov/files/company_tickers.json";
const DEFAULT_FORMS = ["10-K", "10-Q", "8-K"] as const;
const DEFAULT_FILINGS_LIMIT = 10;

const defaultRateLimiter = new SecRateLimiter({ maxPerWindow: 8, windowMs: 1000 });
const cacheByFetch = new WeakMap<FetchLike, SecTickerCache>();
const inflightTickersByCache = new WeakMap<SecTickerCache, Promise<SecTickerCache>>();

export function clearSecTickerCache(): void {
  // WeakMap entries tied to globalThis.fetch can be cleared by replacing/clearing if needed,
  // and callers can also pass an explicit tickerCache or new fetchImpl.
  const globalCache = cacheByFetch.get(globalThis.fetch);
  globalCache?.clear();
}

export function validateSecUserAgent(userAgent: string | null | undefined): string {
  if (typeof userAgent !== "string") {
    throw new DataSourceError({
      source: "sec-edgar",
      message: "SEC EDGAR User-Agent 未配置，已拒绝请求。",
      guidance:
        "请在数据源设置中配置合规 SEC User-Agent（例如：AnchorResearch contact@example.com）。",
    });
  }

  const trimmed = userAgent.trim();
  if (
    trimmed.length === 0 ||
    /[\r\n\0]/.test(trimmed) ||
    (/^(mozilla\/|curl\/|wget\/)/i.test(trimmed) && !trimmed.includes("@"))
  ) {
    throw new DataSourceError({
      source: "sec-edgar",
      message: "SEC EDGAR User-Agent 缺失或格式不合规，已拒绝请求。",
      guidance:
        "请在数据源设置中配置合规 SEC User-Agent（例如：AnchorResearch contact@example.com）。",
    });
  }

  return trimmed;
}

function getCacheForFetch(fetchImpl: FetchLike, explicitCache?: SecTickerCache): SecTickerCache {
  if (explicitCache) return explicitCache;
  let cache = cacheByFetch.get(fetchImpl);
  if (!cache) {
    cache = new Map<string, TickerEntry>();
    cacheByFetch.set(fetchImpl, cache);
  }
  return cache;
}

function formatCik(raw: string | number): string {
  const digits = String(raw).replace(/^CIK/i, "").trim();
  if (!/^\d{1,10}$/.test(digits)) {
    throw new DataSourceError({
      source: "sec-edgar",
      message: `无效的 SEC CIK 格式: ${String(raw)}`,
      guidance: "请输入合法的美股 Ticker（如 AAPL）或不超过 10 位数字的 CIK。",
    });
  }
  return digits.padStart(10, "0");
}

function secBrowseUrl(cik: string): string {
  return `https://www.sec.gov/edgar/browse/?CIK=${cik}`;
}

function secArchiveUrl(
  cik: string,
  accessionNumber: string,
  primaryDocument?: string | null,
): string {
  const cikNum = String(Number(cik));
  const accNoDashes = accessionNumber.replace(/-/g, "");
  if (primaryDocument && primaryDocument.trim().length > 0) {
    return `https://www.sec.gov/Archives/edgar/data/${cikNum}/${accNoDashes}/${primaryDocument.trim()}`;
  }
  return `https://www.sec.gov/Archives/edgar/data/${cikNum}/${accNoDashes}/${accessionNumber}-index.htm`;
}

function guidanceForHttpStatus(status: number): string {
  if (status === 429) {
    return "SEC EDGAR 触发限流（HTTP 429），请稍后重试并确认请求频率不超过 8 req/s。";
  }
  if (status === 403) {
    return "SEC EDGAR 拒绝访问（HTTP 403），请检查数据源设置中的 User-Agent 是否合规（格式：AppName contact@example.com）。";
  }
  if (status === 404) {
    return "SEC EDGAR 未找到对应标的或财报数据（HTTP 404），请确认股票代码或 CIK 是否正确。";
  }
  if (status >= 500) {
    return `SEC EDGAR 服务暂时不可用（HTTP ${status}），请稍后重试。`;
  }
  return `SEC EDGAR 数据源请求失败（HTTP ${status}），请稍后重试。`;
}

async function secFetchJson(
  url: string,
  userAgent: string,
  fetchImpl: FetchLike,
  rateLimiter: SecRateLimiter,
): Promise<unknown> {
  await rateLimiter.acquire();

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: {
        "User-Agent": userAgent,
        Accept: "application/json",
      },
    });
  } catch (error) {
    throw new DataSourceError({
      source: "sec-edgar",
      message: `SEC EDGAR 网络请求失败: ${error instanceof Error ? error.message : String(error)}`,
      guidance: "请检查本地网络连接以及 SEC EDGAR 服务可达性后重试。",
      cause: error,
    });
  }

  if (!response.ok) {
    throw new DataSourceError({
      source: "sec-edgar",
      status: response.status,
      message: `SEC EDGAR 请求失败（HTTP ${response.status}）: ${url}`,
      guidance: guidanceForHttpStatus(response.status),
    });
  }

  try {
    return await response.json();
  } catch (error) {
    throw new DataSourceError({
      source: "sec-edgar",
      status: response.status,
      message: `SEC EDGAR 响应 JSON 解析失败: ${url}`,
      guidance: "上游 SEC EDGAR 返回了非预期格式，请稍后重试。",
      cause: error,
    });
  }
}

function populateTickerCache(cache: SecTickerCache, raw: unknown): SecTickerCache {
  if (!raw || typeof raw !== "object") {
    throw new DataSourceError({
      source: "sec-edgar",
      message: "SEC company_tickers.json 响应结构异常。",
      guidance: "上游 SEC 映射表格式异常，请稍后重试或直接传入 10 位 CIK。",
    });
  }

  const entries = Array.isArray(raw) ? raw : Object.values(raw as Record<string, unknown>);

  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as { cik_str?: unknown; cik?: unknown; ticker?: unknown; title?: unknown };
    const rawCik = item.cik_str ?? item.cik;
    const rawTicker = item.ticker;
    if (
      (typeof rawCik === "number" || typeof rawCik === "string") &&
      typeof rawTicker === "string" &&
      rawTicker.trim().length > 0
    ) {
      const normalizedTicker = rawTicker.trim().toUpperCase();
      const cik = formatCik(rawCik);
      const title =
        typeof item.title === "string" && item.title.trim().length > 0 ? item.title.trim() : null;
      cache.set(normalizedTicker, { cik, title });
    }
  }

  return cache;
}

async function resolveCik(
  tickerOrCik: string,
  userAgent: string,
  fetchImpl: FetchLike,
  rateLimiter: SecRateLimiter,
  tickerCache: SecTickerCache,
): Promise<{ cik: string; ticker: string | null; entityName: string | null }> {
  const trimmed = tickerOrCik.trim();
  if (trimmed.length === 0) {
    throw new DataSourceError({
      source: "sec-edgar",
      message: "股票代码或 CIK 不能为空。",
      guidance: "请输入有效的美股 Ticker（如 AAPL）或 SEC CIK。",
    });
  }

  if (/^(?:CIK)?\d{1,10}$/i.test(trimmed)) {
    return {
      cik: formatCik(trimmed),
      ticker: null,
      entityName: null,
    };
  }

  const normalizedTicker = trimmed.toUpperCase();
  const cached = tickerCache.get(normalizedTicker);
  if (cached) {
    return {
      cik: cached.cik,
      ticker: normalizedTicker,
      entityName: cached.title,
    };
  }

  let inflight = inflightTickersByCache.get(tickerCache);
  if (!inflight) {
    inflight = secFetchJson(SEC_TICKERS_URL, userAgent, fetchImpl, rateLimiter)
      .then((raw) => populateTickerCache(tickerCache, raw))
      .finally(() => {
        inflightTickersByCache.delete(tickerCache);
      });
    inflightTickersByCache.set(tickerCache, inflight);
  }

  const populated = await inflight;
  const resolved = populated.get(normalizedTicker);
  if (!resolved) {
    throw new DataSourceError({
      source: "sec-edgar",
      status: 404,
      message: `SEC EDGAR 未找到标的 ${normalizedTicker} 对应的 CIK。`,
      guidance: "请确认美股代码拼写正确，或直接传入 SEC 10 位 CIK。",
    });
  }

  return {
    cik: resolved.cik,
    ticker: normalizedTicker,
    entityName: resolved.title,
  };
}

interface RawFactEntry {
  val?: unknown;
  form?: unknown;
  fy?: unknown;
  fp?: unknown;
  start?: unknown;
  end?: unknown;
  filed?: unknown;
  accn?: unknown;
}

interface RawConcept {
  label?: unknown;
  units?: Record<string, unknown>;
}

const REVENUE_TAGS = [
  "RevenueFromContractWithCustomerExcludingAssessedTax",
  "RevenueFromContractWithCustomerIncludingAssessedTax",
  "Revenues",
  "SalesRevenueNet",
  "SalesRevenueGoodsNet",
] as const;

const NET_INCOME_TAGS = [
  "NetIncomeLoss",
  "ProfitLoss",
  "NetIncomeLossAvailableToCommonStockholdersBasic",
] as const;

const OPERATING_CASH_FLOW_TAGS = [
  "NetCashProvidedByUsedInOperatingActivities",
  "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations",
] as const;

const CAPEX_TAGS = [
  "PaymentsToAcquirePropertyPlantAndEquipment",
  "PaymentsToAcquireProductiveAssets",
  "CapitalExpendituresIncurredButNotYetPaid",
] as const;

const TOTAL_DEBT_TAGS = [
  "LongTermDebtAndCapitalLeaseObligations",
  "LongTermDebt",
  "LongTermDebtNoncurrent",
  "DebtCurrent",
  "ShortTermBorrowings",
] as const;

const CASH_TAGS = [
  "CashAndCashEquivalentsAtCarryingValue",
  "CashCashEquivalentsAndShortTermInvestments",
  "CashAndCashEquivalentsAtCarryingValueIncludingDiscontinuedOperations",
  "Cash",
] as const;

function pickBestUnitEntries(units: Record<string, unknown>): [string, RawFactEntry[]] | null {
  if (Array.isArray(units.USD)) {
    return ["USD", units.USD as RawFactEntry[]];
  }
  for (const [unit, value] of Object.entries(units)) {
    if (Array.isArray(value) && value.length > 0) {
      return [unit, value as RawFactEntry[]];
    }
  }
  return null;
}

function isAnnualEntry(entry: RawFactEntry): boolean {
  const form = typeof entry.form === "string" ? entry.form.toUpperCase() : "";
  const fp = typeof entry.fp === "string" ? entry.fp.toUpperCase() : "";
  return form === "10-K" || form === "20-F" || form === "40-F" || fp === "FY";
}

function compareFactEntriesDesc(a: RawFactEntry, b: RawFactEntry): number {
  const endA = typeof a.end === "string" ? a.end : "";
  const endB = typeof b.end === "string" ? b.end : "";
  if (endA !== endB) return endB.localeCompare(endA);
  const filedA = typeof a.filed === "string" ? a.filed : "";
  const filedB = typeof b.filed === "string" ? b.filed : "";
  return filedB.localeCompare(filedA);
}

function extractFactMetric(
  taxonomy: Record<string, unknown> | undefined,
  tags: readonly string[],
  cik: string,
  preferAnnual: boolean,
): SecFactMetric | null {
  if (!taxonomy) return null;

  for (const tag of tags) {
    const rawConcept = taxonomy[tag];
    if (!rawConcept || typeof rawConcept !== "object") continue;
    const concept = rawConcept as RawConcept;
    if (!concept.units || typeof concept.units !== "object") continue;

    const unitPair = pickBestUnitEntries(concept.units);
    if (!unitPair) continue;
    const [unit, entries] = unitPair;

    const validEntries = entries.filter(
      (entry) => typeof entry.val === "number" && Number.isFinite(entry.val),
    );
    if (validEntries.length === 0) continue;

    const annualEntries = preferAnnual ? validEntries.filter(isAnnualEntry) : [];
    const pool = annualEntries.length > 0 ? annualEntries : validEntries;
    const sorted = [...pool].sort(compareFactEntriesDesc);
    const chosen = sorted[0];
    if (!chosen || typeof chosen.val !== "number") continue;

    const accn =
      typeof chosen.accn === "string" && chosen.accn.trim().length > 0 ? chosen.accn.trim() : null;

    return {
      value: chosen.val,
      unit,
      tag,
      label: typeof concept.label === "string" ? concept.label : null,
      form: typeof chosen.form === "string" ? chosen.form : null,
      fy: typeof chosen.fy === "number" && Number.isFinite(chosen.fy) ? chosen.fy : null,
      fp: typeof chosen.fp === "string" ? chosen.fp : null,
      start: typeof chosen.start === "string" ? chosen.start : null,
      end: typeof chosen.end === "string" ? chosen.end : null,
      filed: typeof chosen.filed === "string" ? chosen.filed : null,
      accessionNumber: accn,
      sourceUrl: accn ? secArchiveUrl(cik, accn) : secBrowseUrl(cik),
    };
  }

  return null;
}

export async function fetchSecCompanyFacts(
  tickerOrCik: string,
  options: SecRequestOptions = {},
): Promise<SecCompanyFactsResult> {
  const userAgent = validateSecUserAgent(options.userAgent);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const rateLimiter = options.rateLimiter ?? defaultRateLimiter;
  const tickerCache = getCacheForFetch(fetchImpl, options.tickerCache);
  const now = options.now ?? (() => new Date());

  const resolved = await resolveCik(tickerOrCik, userAgent, fetchImpl, rateLimiter, tickerCache);
  const apiUrl = `https://data.sec.gov/api/xbrl/companyfacts/CIK${resolved.cik}.json`;
  const raw = await secFetchJson(apiUrl, userAgent, fetchImpl, rateLimiter);

  if (!raw || typeof raw !== "object") {
    throw new DataSourceError({
      source: "sec-edgar",
      message: `SEC companyfacts 响应结构异常: ${apiUrl}`,
      guidance: "上游 SEC EDGAR 返回了非预期数据格式，请稍后重试。",
    });
  }

  const data = raw as {
    entityName?: unknown;
    facts?: Record<string, unknown>;
  };

  const facts = data.facts && typeof data.facts === "object" ? data.facts : {};
  const usGaap =
    facts["us-gaap"] && typeof facts["us-gaap"] === "object"
      ? (facts["us-gaap"] as Record<string, unknown>)
      : undefined;

  const metrics = {
    revenue: extractFactMetric(usGaap, REVENUE_TAGS, resolved.cik, true),
    netIncome: extractFactMetric(usGaap, NET_INCOME_TAGS, resolved.cik, true),
    operatingCashFlow: extractFactMetric(usGaap, OPERATING_CASH_FLOW_TAGS, resolved.cik, true),
    capex: extractFactMetric(usGaap, CAPEX_TAGS, resolved.cik, true),
    totalDebt: extractFactMetric(usGaap, TOTAL_DEBT_TAGS, resolved.cik, false),
    cash: extractFactMetric(usGaap, CASH_TAGS, resolved.cik, false),
  };

  const filedDates = Object.values(metrics)
    .map((m) => m?.filed ?? null)
    .filter((d): d is string => d !== null)
    .sort();

  const entityName =
    typeof data.entityName === "string" && data.entityName.trim().length > 0
      ? data.entityName.trim()
      : resolved.entityName;

  return {
    cik: resolved.cik,
    ticker: resolved.ticker,
    entityName,
    metrics,
    asOf: filedDates.at(-1) ?? now().toISOString(),
    sourceUrl: secBrowseUrl(resolved.cik),
    apiUrl,
  };
}

export async function fetchSecFilings(
  tickerOrCik: string,
  options: SecFilingsOptions = {},
): Promise<SecFilingsResult> {
  const userAgent = validateSecUserAgent(options.userAgent);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const rateLimiter = options.rateLimiter ?? defaultRateLimiter;
  const tickerCache = getCacheForFetch(fetchImpl, options.tickerCache);
  const now = options.now ?? (() => new Date());

  const targetForms = new Set(
    (options.forms && options.forms.length > 0 ? options.forms : DEFAULT_FORMS).map((f) =>
      f.trim().toUpperCase(),
    ),
  );
  const limit = Math.max(1, Math.floor(options.limit ?? DEFAULT_FILINGS_LIMIT));

  const resolved = await resolveCik(tickerOrCik, userAgent, fetchImpl, rateLimiter, tickerCache);
  const apiUrl = `https://data.sec.gov/submissions/CIK${resolved.cik}.json`;
  const raw = await secFetchJson(apiUrl, userAgent, fetchImpl, rateLimiter);

  if (!raw || typeof raw !== "object") {
    throw new DataSourceError({
      source: "sec-edgar",
      message: `SEC submissions 响应结构异常: ${apiUrl}`,
      guidance: "上游 SEC EDGAR 返回了非预期数据格式，请稍后重试。",
    });
  }

  const data = raw as {
    name?: unknown;
    tickers?: unknown;
    filings?: {
      recent?: {
        accessionNumber?: unknown;
        filingDate?: unknown;
        reportDate?: unknown;
        form?: unknown;
        primaryDocument?: unknown;
        primaryDocDescription?: unknown;
      };
    };
  };

  const recent = data.filings?.recent;
  const accessionNumbers = Array.isArray(recent?.accessionNumber) ? recent.accessionNumber : [];
  const filingDates = Array.isArray(recent?.filingDate) ? recent.filingDate : [];
  const reportDates = Array.isArray(recent?.reportDate) ? recent.reportDate : [];
  const forms = Array.isArray(recent?.form) ? recent.form : [];
  const primaryDocuments = Array.isArray(recent?.primaryDocument) ? recent.primaryDocument : [];
  const descriptions = Array.isArray(recent?.primaryDocDescription)
    ? recent.primaryDocDescription
    : [];

  const filings: SecFilingItem[] = [];
  for (let i = 0; i < accessionNumbers.length && filings.length < limit; i++) {
    const rawForm = forms[i];
    const rawAccn = accessionNumbers[i];
    const rawDate = filingDates[i];
    if (typeof rawForm !== "string" || typeof rawAccn !== "string" || typeof rawDate !== "string") {
      continue;
    }

    const form = rawForm.trim();
    if (!targetForms.has(form.toUpperCase())) {
      continue;
    }

    const accessionNumber = rawAccn.trim();
    const primaryDocument =
      typeof primaryDocuments[i] === "string" && primaryDocuments[i].trim().length > 0
        ? primaryDocuments[i].trim()
        : null;
    const reportDate =
      typeof reportDates[i] === "string" && reportDates[i].trim().length > 0
        ? reportDates[i].trim()
        : null;
    const description =
      typeof descriptions[i] === "string" && descriptions[i].trim().length > 0
        ? descriptions[i].trim()
        : null;

    filings.push({
      accessionNumber,
      form,
      filingDate: rawDate.trim(),
      reportDate,
      primaryDocument,
      description,
      url: secArchiveUrl(resolved.cik, accessionNumber, primaryDocument),
    });
  }

  const firstTicker =
    Array.isArray(data.tickers) && typeof data.tickers[0] === "string"
      ? data.tickers[0].trim().toUpperCase()
      : null;

  const entityName =
    typeof data.name === "string" && data.name.trim().length > 0
      ? data.name.trim()
      : resolved.entityName;

  return {
    cik: resolved.cik,
    ticker: resolved.ticker ?? firstTicker,
    entityName,
    filings,
    asOf: filings[0]?.filingDate ?? now().toISOString(),
    sourceUrl: secBrowseUrl(resolved.cik),
    apiUrl,
  };
}

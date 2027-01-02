import { sanitizeDisplayText } from "@/utils/export-report";
import { isDateOnly, isFiniteNumber } from "@/utils/format";
import type { EvidenceRecord, ReportBundle } from "@anchor/shared";

export type FinancialPeriodKind = "annual" | "q3" | "h1" | "q1" | "quarterly" | "other";

export type FinancialViewMode = "annual" | "quarterly" | "all";

export interface FinancialPeriodPoint {
  periodKey: string;
  label: string;
  fullLabel: string;
  reportDate: string;
  periodKind: FinancialPeriodKind;
  cumulative: boolean;
  revenue: number | null;
  revenueYoY: number | null;
  netProfit: number | null;
  netProfitYoY: number | null;
}

export interface FinancialTrendSeries {
  source: "eastmoney:fundamentals" | "sec:statements";
  ticker: string;
  name: string | null;
  currency: string | null;
  currencyUnverified: boolean;
  evidenceIds: string[];
  annualPoints: FinancialPeriodPoint[];
  quarterlyPoints: FinancialPeriodPoint[];
  allPoints: FinancialPeriodPoint[];
  defaultMode: FinancialViewMode;
  availableModes: Array<{ id: FinancialViewMode; label: string }>;
}

export interface ExtractFinancialSeriesOptions {
  requestedTicker?: string | null;
  citedIds?: ReadonlySet<string>;
  maxSeries?: number;
}

const UNKNOWN_CURRENCY_KEY = "__UNKNOWN__";
const DAY_MS = 86_400_000;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function finiteOrNull(value: unknown): number | null {
  return isFiniteNumber(value) ? value : null;
}

function cleanText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = sanitizeDisplayText(value).trim();
  return cleaned.length > 0 ? cleaned : null;
}

function normalizeTicker(value: unknown): string | null {
  const cleaned = cleanText(value);
  return cleaned ? cleaned.toUpperCase() : null;
}

function round2(value: number): number {
  const sign = value < 0 ? -1 : 1;
  const rounded = (sign * Math.round((Math.abs(value) + Number.EPSILON) * 100)) / 100;
  return rounded === 0 ? 0 : rounded;
}

function computeYoY(curr: number | null, prev: number | null): number | null {
  if (curr === null || prev === null || prev <= 0) return null;
  const pct = ((curr - prev) / prev) * 100;
  return Number.isFinite(pct) ? round2(pct) : null;
}

function daysBetween(earlierDate: string, laterDate: string): number {
  const earlierMs = Date.parse(`${earlierDate}T00:00:00Z`);
  const laterMs = Date.parse(`${laterDate}T00:00:00Z`);
  if (!Number.isFinite(earlierMs) || !Number.isFinite(laterMs)) return Number.NaN;
  return (laterMs - earlierMs) / DAY_MS;
}

function countFiniteMetrics(values: readonly (number | null)[]): number {
  let count = 0;
  for (const val of values) {
    if (val !== null) count += 1;
  }
  return count;
}

function classifyEastmoneyPeriod(
  reportType: string | null,
  reportDate: string,
): { periodKind: FinancialPeriodKind; cumulative: boolean } {
  if (reportType) {
    if (reportType.includes("年报")) return { periodKind: "annual", cumulative: false };
    if (reportType.includes("三季")) return { periodKind: "q3", cumulative: true };
    if (reportType.includes("中报") || reportType.includes("半年")) {
      return { periodKind: "h1", cumulative: true };
    }
    if (reportType.includes("一季")) return { periodKind: "q1", cumulative: true };
  }
  if (reportDate.endsWith("-12-31")) return { periodKind: "annual", cumulative: false };
  if (reportDate.endsWith("-09-30")) return { periodKind: "q3", cumulative: true };
  if (reportDate.endsWith("-06-30")) return { periodKind: "h1", cumulative: true };
  if (reportDate.endsWith("-03-31")) return { periodKind: "q1", cumulative: true };
  return { periodKind: "other", cumulative: false };
}

function formatEastmoneyLabels(
  reportType: string | null,
  reportDate: string,
  periodKind: FinancialPeriodKind,
): { label: string; fullLabel: string } {
  const yearMatch = reportType ? /(?:19|20)\d{2}/.exec(reportType) : null;
  const yearStr = yearMatch?.[0] ?? reportDate.slice(0, 4);
  const yy = yearStr.slice(-2);

  switch (periodKind) {
    case "annual":
      return { label: `${yy}FY`, fullLabel: `${yearStr}年报 (${reportDate})` };
    case "q3":
      return { label: `${yy}Q3`, fullLabel: `${yearStr}三季报 (${reportDate})` };
    case "h1":
      return { label: `${yy}H1`, fullLabel: `${yearStr}中报 (${reportDate})` };
    case "q1":
      return { label: `${yy}Q1`, fullLabel: `${yearStr}一季报 (${reportDate})` };
    default:
      return {
        label: `${yy}/${reportDate.slice(5, 7)}`,
        fullLabel: `${reportType ?? "报告期"} (${reportDate})`,
      };
  }
}

interface EastmoneyRowCandidate {
  reportDate: string;
  noticeDate: string;
  asOfMs: number;
  reportType: string | null;
  revenue: number | null;
  revenueYoY: number | null;
  netProfit: number | null;
  netProfitYoY: number | null;
  metricCount: number;
}

interface EastmoneyGroupBucket {
  ticker: string;
  name: string | null;
  currency: string | null;
  currencyUnverified: boolean;
  evidenceIds: Set<string>;
  rowsByDate: Map<string, EastmoneyRowCandidate>;
}

function isBetterEastmoneyRow(
  candidate: EastmoneyRowCandidate,
  existing: EastmoneyRowCandidate,
): boolean {
  if (candidate.metricCount !== existing.metricCount) {
    return candidate.metricCount > existing.metricCount;
  }
  if (candidate.noticeDate !== existing.noticeDate) {
    return candidate.noticeDate > existing.noticeDate;
  }
  return candidate.asOfMs > existing.asOfMs;
}

function buildEastmoneySeries(bucket: EastmoneyGroupBucket): FinancialTrendSeries | null {
  const sortedRows = [...bucket.rowsByDate.values()].sort((a, b) =>
    a.reportDate.localeCompare(b.reportDate),
  );
  if (sortedRows.length < 2) return null;

  const allPoints: FinancialPeriodPoint[] = sortedRows.map((row) => {
    const { periodKind, cumulative } = classifyEastmoneyPeriod(row.reportType, row.reportDate);
    const { label, fullLabel } = formatEastmoneyLabels(row.reportType, row.reportDate, periodKind);
    return {
      periodKey: row.reportDate,
      label,
      fullLabel,
      reportDate: row.reportDate,
      periodKind,
      cumulative,
      revenue: row.revenue,
      revenueYoY: row.revenueYoY,
      netProfit: row.netProfit,
      netProfitYoY: row.netProfitYoY,
    };
  });

  const annualPoints = allPoints.filter((point) => point.periodKind === "annual");
  const hasMultipleAnnual = annualPoints.length >= 2;
  const defaultMode: FinancialViewMode = hasMultipleAnnual ? "annual" : "all";
  const availableModes: Array<{ id: FinancialViewMode; label: string }> = hasMultipleAnnual
    ? allPoints.length > annualPoints.length
      ? [
          { id: "annual", label: "年度" },
          { id: "all", label: "全部报告期" },
        ]
      : [{ id: "annual", label: "年度" }]
    : [{ id: "all", label: "全部报告期" }];

  return {
    source: "eastmoney:fundamentals",
    ticker: bucket.ticker,
    name: bucket.name,
    currency: bucket.currency,
    currencyUnverified: bucket.currencyUnverified,
    evidenceIds: [...bucket.evidenceIds],
    annualPoints,
    quarterlyPoints: [],
    allPoints,
    defaultMode,
    availableModes,
  };
}

interface SecRowCandidate {
  periodEnd: string;
  filed: string;
  fiscalYear: number | null;
  fiscalPeriod: string | null;
  revenue: number | null;
  netProfit: number | null;
  metricCount: number;
}

interface SecGroupBucket {
  ticker: string;
  name: string | null;
  currency: string | null;
  currencyUnverified: boolean;
  evidenceIds: Set<string>;
  annualByEnd: Map<string, SecRowCandidate>;
  quarterlyByEnd: Map<string, SecRowCandidate>;
}

function isBetterSecRow(candidate: SecRowCandidate, existing: SecRowCandidate): boolean {
  if (candidate.filed !== existing.filed) {
    return candidate.filed > existing.filed;
  }
  return candidate.metricCount > existing.metricCount;
}

function toSecAnnualPoints(rows: readonly SecRowCandidate[]): FinancialPeriodPoint[] {
  const sorted = [...rows].sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
  return sorted.map((curr, idx) => {
    const prev = idx > 0 ? sorted[idx - 1] : undefined;
    const isConsecutive =
      prev !== undefined &&
      ((curr.fiscalYear !== null &&
        prev.fiscalYear !== null &&
        curr.fiscalYear === prev.fiscalYear + 1) ||
        (() => {
          const days = daysBetween(prev.periodEnd, curr.periodEnd);
          return days >= 330 && days <= 400;
        })());
    const year = curr.fiscalYear ?? Number.parseInt(curr.periodEnd.slice(0, 4), 10);
    const yearStr = Number.isFinite(year) ? String(year) : curr.periodEnd.slice(0, 4);
    return {
      periodKey: curr.periodEnd,
      label: `${yearStr.slice(-2)}FY`,
      fullLabel: `FY${yearStr} (${curr.periodEnd})`,
      reportDate: curr.periodEnd,
      periodKind: "annual",
      cumulative: false,
      revenue: curr.revenue,
      revenueYoY: isConsecutive && prev ? computeYoY(curr.revenue, prev.revenue) : null,
      netProfit: curr.netProfit,
      netProfitYoY: isConsecutive && prev ? computeYoY(curr.netProfit, prev.netProfit) : null,
    };
  });
}

function findPrevSecQuarter(
  sorted: readonly SecRowCandidate[],
  currIndex: number,
): SecRowCandidate | undefined {
  const curr = sorted[currIndex];
  if (!curr) return undefined;
  for (let i = currIndex - 1; i >= 0; i -= 1) {
    const prev = sorted[i];
    if (!prev) continue;
    const fiscalMatch =
      curr.fiscalYear !== null &&
      prev.fiscalYear !== null &&
      curr.fiscalPeriod !== null &&
      prev.fiscalPeriod === curr.fiscalPeriod &&
      curr.fiscalYear === prev.fiscalYear + 1;
    const days = daysBetween(prev.periodEnd, curr.periodEnd);
    const dateMatch = days >= 350 && days <= 380;
    if (fiscalMatch || dateMatch) return prev;
  }
  return undefined;
}

function toSecQuarterlyPoints(rows: readonly SecRowCandidate[]): FinancialPeriodPoint[] {
  const sorted = [...rows].sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
  return sorted.map((curr, idx) => {
    const prev = findPrevSecQuarter(sorted, idx);
    const year = curr.fiscalYear ?? Number.parseInt(curr.periodEnd.slice(0, 4), 10);
    const yearStr = Number.isFinite(year) ? String(year) : curr.periodEnd.slice(0, 4);
    const fp = curr.fiscalPeriod ?? "Q";
    return {
      periodKey: curr.periodEnd,
      label: `${yearStr.slice(-2)}${fp}`,
      fullLabel: `FY${yearStr} ${fp} (${curr.periodEnd})`,
      reportDate: curr.periodEnd,
      periodKind: "quarterly",
      cumulative: false,
      revenue: curr.revenue,
      revenueYoY: prev ? computeYoY(curr.revenue, prev.revenue) : null,
      netProfit: curr.netProfit,
      netProfitYoY: prev ? computeYoY(curr.netProfit, prev.netProfit) : null,
    };
  });
}

function buildSecSeries(bucket: SecGroupBucket): FinancialTrendSeries | null {
  const annualPoints = toSecAnnualPoints([...bucket.annualByEnd.values()]);
  const quarterlyPoints = toSecQuarterlyPoints([...bucket.quarterlyByEnd.values()]);
  const hasAnnual = annualPoints.length >= 2;
  const hasQuarterly = quarterlyPoints.length >= 2;
  if (!hasAnnual && !hasQuarterly) return null;

  const defaultMode: FinancialViewMode = hasAnnual ? "annual" : "quarterly";
  const availableModes: Array<{ id: FinancialViewMode; label: string }> = hasAnnual
    ? hasQuarterly
      ? [
          { id: "annual", label: "年度" },
          { id: "quarterly", label: "季度" },
        ]
      : [{ id: "annual", label: "年度" }]
    : [{ id: "quarterly", label: "季度" }];

  const allPoints = [...annualPoints, ...quarterlyPoints].sort((a, b) =>
    a.reportDate.localeCompare(b.reportDate),
  );

  return {
    source: "sec:statements",
    ticker: bucket.ticker,
    name: bucket.name,
    currency: bucket.currency,
    currencyUnverified: bucket.currencyUnverified,
    evidenceIds: [...bucket.evidenceIds],
    annualPoints,
    quarterlyPoints,
    allPoints,
    defaultMode,
    availableModes,
  };
}

function shouldIncludeRecord(
  record: EvidenceRecord,
  ticker: string,
  requestedTicker: string,
  citedIds: ReadonlySet<string> | undefined,
): boolean {
  if (!citedIds) return true;
  if (citedIds.has(record.evidenceId)) return true;
  return requestedTicker.length > 0 && ticker === requestedTicker;
}

function ingestEastmoneyRecord(
  record: EvidenceRecord,
  payload: Record<string, unknown>,
  buckets: Map<string, EastmoneyGroupBucket>,
  requestedTicker: string,
  citedIds: ReadonlySet<string> | undefined,
): void {
  const ticker = normalizeTicker(payload.ticker);
  if (!ticker || !shouldIncludeRecord(record, ticker, requestedTicker, citedIds)) return;
  if (!Array.isArray(payload.periods)) return;

  const isHk = payload.market === "hk_equity";
  const rawReportingCurrency = cleanText(payload.reportingCurrency)?.toUpperCase() ?? null;
  // Never fall back to valuationCurrency (e.g. HKD) for reporting amounts.
  const currency = isHk || rawReportingCurrency === null ? null : rawReportingCurrency;
  const currencyUnverified = isHk || rawReportingCurrency === null;
  const name = cleanText(payload.name);
  const asOfMs = Date.parse(record.asOf);
  const groupKey = `${ticker}::${currency ?? UNKNOWN_CURRENCY_KEY}`;

  let bucket = buckets.get(groupKey);
  if (!bucket) {
    bucket = {
      ticker,
      name,
      currency,
      currencyUnverified,
      evidenceIds: new Set<string>(),
      rowsByDate: new Map<string, EastmoneyRowCandidate>(),
    };
    buckets.set(groupKey, bucket);
  } else if (!bucket.name && name) {
    bucket.name = name;
  }

  let contributed = false;
  for (const item of payload.periods) {
    const row = asRecord(item);
    if (!row) continue;
    const reportDate = typeof row.reportDate === "string" ? row.reportDate.trim() : "";
    if (!isDateOnly(reportDate)) continue;
    const revenue = finiteOrNull(row.revenue);
    const netProfit = finiteOrNull(row.netProfit);
    if (revenue === null && netProfit === null) continue;
    const revenueYoY = finiteOrNull(row.revenueYoY);
    const netProfitYoY = finiteOrNull(row.netProfitYoY);
    const candidate: EastmoneyRowCandidate = {
      reportDate,
      noticeDate:
        typeof row.noticeDate === "string" && isDateOnly(row.noticeDate) ? row.noticeDate : "",
      asOfMs: Number.isFinite(asOfMs) ? asOfMs : 0,
      reportType: cleanText(row.reportType),
      revenue,
      revenueYoY,
      netProfit,
      netProfitYoY,
      metricCount: countFiniteMetrics([revenue, netProfit, revenueYoY, netProfitYoY]),
    };
    const existing = bucket.rowsByDate.get(reportDate);
    if (!existing || isBetterEastmoneyRow(candidate, existing)) {
      bucket.rowsByDate.set(reportDate, candidate);
    }
    contributed = true;
  }

  if (contributed) {
    bucket.evidenceIds.add(record.evidenceId);
  }
}

function classifySecBucket(
  statementPeriod: unknown,
  fiscalPeriod: string | null,
  form: string | null,
): "annual" | "quarterly" | null {
  if (statementPeriod === "annual") return "annual";
  if (statementPeriod === "quarterly") return "quarterly";
  if (fiscalPeriod === "FY" || form?.startsWith("10-K")) return "annual";
  if ((fiscalPeriod !== null && /^Q[1-4]$/.test(fiscalPeriod)) || form?.startsWith("10-Q")) {
    return "quarterly";
  }
  return null;
}

function ingestSecRecord(
  record: EvidenceRecord,
  payload: Record<string, unknown>,
  buckets: Map<string, SecGroupBucket>,
  requestedTicker: string,
  citedIds: ReadonlySet<string> | undefined,
): void {
  if (payload.statement !== "income_statement" && payload.statement !== "all") return;
  const ticker = normalizeTicker(payload.ticker);
  if (!ticker || !shouldIncludeRecord(record, ticker, requestedTicker, citedIds)) return;
  if (!Array.isArray(payload.periods)) return;

  const entityName = cleanText(payload.entityName);

  for (const item of payload.periods) {
    const rec = asRecord(item);
    if (!rec) continue;
    const periodEnd = typeof rec.periodEnd === "string" ? rec.periodEnd.trim() : "";
    if (!isDateOnly(periodEnd)) continue;

    const metrics = asRecord(rec.metrics);
    if (!metrics) continue;
    const revenue = finiteOrNull(metrics.revenue);
    const netProfit = finiteOrNull(metrics.netIncome);
    if (revenue === null && netProfit === null) continue;

    const fiscalPeriod = cleanText(rec.fiscalPeriod)?.toUpperCase() ?? null;
    const form = cleanText(rec.form)?.toUpperCase() ?? null;
    const bucketKind = classifySecBucket(payload.period, fiscalPeriod, form);
    if (!bucketKind) continue;

    const currency = cleanText(rec.currency)?.toUpperCase() ?? null;
    const currencyUnverified = currency === null;
    const groupKey = `${ticker}::${currency ?? UNKNOWN_CURRENCY_KEY}`;

    let bucket = buckets.get(groupKey);
    if (!bucket) {
      bucket = {
        ticker,
        name: entityName,
        currency,
        currencyUnverified,
        evidenceIds: new Set<string>(),
        annualByEnd: new Map<string, SecRowCandidate>(),
        quarterlyByEnd: new Map<string, SecRowCandidate>(),
      };
      buckets.set(groupKey, bucket);
    } else if (!bucket.name && entityName) {
      bucket.name = entityName;
    }

    const fiscalYear =
      typeof rec.fiscalYear === "number" && Number.isInteger(rec.fiscalYear)
        ? rec.fiscalYear
        : null;
    const filed = typeof rec.filed === "string" && isDateOnly(rec.filed) ? rec.filed : "";
    const candidate: SecRowCandidate = {
      periodEnd,
      filed,
      fiscalYear,
      fiscalPeriod,
      revenue,
      netProfit,
      metricCount: countFiniteMetrics([revenue, netProfit]),
    };

    const targetMap = bucketKind === "annual" ? bucket.annualByEnd : bucket.quarterlyByEnd;
    const existing = targetMap.get(periodEnd);
    if (!existing || isBetterSecRow(candidate, existing)) {
      targetMap.set(periodEnd, candidate);
    }
    bucket.evidenceIds.add(record.evidenceId);
  }
}

export function getSeriesPointsForMode(
  series: FinancialTrendSeries,
  mode: FinancialViewMode,
): FinancialPeriodPoint[] {
  if (mode === "annual") return series.annualPoints;
  if (mode === "quarterly") return series.quarterlyPoints;
  return series.allPoints;
}

/**
 * Extract normalized multi-period financial trend series from same-session frozen evidence.
 * Returns at most `maxSeries` (default 2) series prioritized by `requestedTicker` and citations.
 * Any ticker/currency group with fewer than 2 usable periods is omitted.
 */
export function extractFinancialSeries(
  bundle: Pick<ReportBundle, "sessionId" | "frozenEvidence">,
  options: ExtractFinancialSeriesOptions = {},
): FinancialTrendSeries[] {
  if (!bundle.sessionId) return [];

  const requestedTicker = normalizeTicker(options.requestedTicker) ?? "";
  const citedIds = options.citedIds;
  const maxSeries = Math.max(1, options.maxSeries ?? 2);

  const eastmoneyBuckets = new Map<string, EastmoneyGroupBucket>();
  const secBuckets = new Map<string, SecGroupBucket>();

  for (const record of bundle.frozenEvidence) {
    if (record.sessionId !== bundle.sessionId || record.kind !== "data") continue;
    const payload = asRecord(record.rawPayload);
    if (!payload) continue;

    if (record.source === "eastmoney:fundamentals") {
      ingestEastmoneyRecord(record, payload, eastmoneyBuckets, requestedTicker, citedIds);
    } else if (record.source === "sec:statements") {
      ingestSecRecord(record, payload, secBuckets, requestedTicker, citedIds);
    }
  }

  const results: FinancialTrendSeries[] = [];
  for (const bucket of eastmoneyBuckets.values()) {
    const series = buildEastmoneySeries(bucket);
    if (series) results.push(series);
  }
  for (const bucket of secBuckets.values()) {
    const series = buildSecSeries(bucket);
    if (series) results.push(series);
  }

  results.sort((a, b) => {
    const aReq = Number(requestedTicker.length > 0 && a.ticker === requestedTicker);
    const bReq = Number(requestedTicker.length > 0 && b.ticker === requestedTicker);
    if (aReq !== bReq) return bReq - aReq;

    const aCited = Number(citedIds ? a.evidenceIds.some((id) => citedIds.has(id)) : false);
    const bCited = Number(citedIds ? b.evidenceIds.some((id) => citedIds.has(id)) : false);
    if (aCited !== bCited) return bCited - aCited;

    const aCount = getSeriesPointsForMode(a, a.defaultMode).length;
    const bCount = getSeriesPointsForMode(b, b.defaultMode).length;
    if (aCount !== bCount) return bCount - aCount;

    const aLatest = a.allPoints.at(-1)?.reportDate ?? "";
    const bLatest = b.allPoints.at(-1)?.reportDate ?? "";
    if (aLatest !== bLatest) return bLatest.localeCompare(aLatest);

    return `${a.ticker}:${a.currency ?? ""}`.localeCompare(`${b.ticker}:${b.currency ?? ""}`);
  });

  return results.slice(0, maxSeries);
}

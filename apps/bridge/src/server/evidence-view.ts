import type { EvidenceRecord, ReportBundle, WorkbenchEvent } from "@anchor/shared";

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
  ],
  "sec:company_facts": [
    "ticker",
    "cik",
    "metrics",
    "revenue",
    "netIncome",
    "operatingCashFlow",
    "capex",
    "totalDebt",
    "cash",
    "value",
    "unit",
    "fy",
    "fp",
    "start",
    "end",
    "filed",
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
  "year",
  "flow",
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
]);

function project(value: unknown, fields: readonly string[], depth = 0, field = ""): unknown {
  if (depth > 5) return undefined;
  if (field === "ticker")
    return typeof value === "string" && /^[A-Z][A-Z0-9.\-]{0,15}$/.test(value) ? value : undefined;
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
    if (
      parsed.hostname === "www.sec.gov" &&
      parsed.pathname === "/edgar/browse/" &&
      /^\?CIK=\d+$/.test(parsed.search)
    )
      return parsed.href;
    if (parsed.search) return null;
    if (
      parsed.hostname === "finance.yahoo.com" &&
      /^\/quote\/[A-Za-z0-9.^=-]+(?:\/history)?\/?$/.test(parsed.pathname)
    )
      return parsed.href;
    if (
      ["www.sec.gov", "data.sec.gov"].includes(parsed.hostname) &&
      /^\/(?:Archives\/edgar\/data\/\d+\/\d+\/[A-Za-z0-9_.-]+|api\/xbrl\/companyfacts\/CIK\d+\.json|submissions\/CIK\d+\.json)$/.test(
        parsed.pathname,
      )
    )
      return parsed.href;
  } catch {
    /* no public link */
  }
  return null;
}

export function evidenceView(record: EvidenceRecord): EvidenceRecord {
  const fields =
    record.kind === "compute" && record.source.startsWith("quant:")
      ? computeFields
      : record.kind === "data"
        ? Object.hasOwn(dataFields, record.source)
          ? dataFields[record.source]
          : undefined
        : undefined;
  const projected = fields ? (project(record.rawPayload, fields) ?? null) : null;
  const rsi = rsiObservations(record);
  const payload =
    rsi.length && projected && typeof projected === "object" && !Array.isArray(projected)
      ? { ...projected, results: rsi }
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
    ...(record.kind === "data_gap"
      ? { summary: "数据源请求失败；请检查数据源状态或重试。未取得可引用的数据。" }
      : {}),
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
  if (event.type === "evidence.recorded")
    return {
      ...event,
      ...(event.kind === "data_gap"
        ? { summary: "数据源请求失败；请检查数据源状态或重试。未取得可引用的数据。" }
        : {}),
      url: publicUrl(event.url),
      rawPayload: record ? evidenceView(record).rawPayload : null,
    };
  return event;
}

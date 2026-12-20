import { isDateOnly } from "@/utils/format";
import type { EvidenceRecord, MarketSnapshot, ResearchOverview } from "@anchor/shared";

type Analysis = NonNullable<ResearchOverview["analyses"]>[number];
type Metric = NonNullable<Analysis["metrics"]>[number];

export interface MetricView extends Metric {
  symbol: string | undefined;
  inputSymbols: string[];
  unknownInputs: boolean;
  financial: boolean;
  start: string | undefined;
  end: string | undefined;
  fy: number | undefined;
  fp: string | undefined;
  filed: string | undefined;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
function date(value: unknown): string | undefined {
  return typeof value === "string" && isDateOnly(value) ? value : undefined;
}

function evidenceSymbol(
  record: EvidenceRecord,
  snapshots: readonly MarketSnapshot[],
): string | undefined {
  if (record.kind !== "data") return undefined;
  const snapshot = snapshots.find((item) => item.evidenceId === record.evidenceId);
  if (snapshot) return snapshot.symbol;
  if (record.source !== "sec:company_facts") return undefined;
  const payload = object(record.rawPayload);
  const ticker = payload?.ticker;
  const cik = payload?.cik;
  // SEC's resolved ticker is available for ticker requests. A CIK alone does not establish a trading symbol.
  return typeof ticker === "string" &&
    /^[A-Z][A-Z0-9.\-]{0,15}$/.test(ticker) &&
    typeof cik === "string" &&
    /^\d{10}$/.test(cik) &&
    record.url === `https://www.sec.gov/edgar/browse/?CIK=${cik}` &&
    record.title === `SEC EDGAR Company Facts: ${ticker}`
    ? ticker
    : undefined;
}

/** Attribute each metric to its own audited observation, never the session ticker. */
export function metricView(
  metric: Metric,
  records: ReadonlyMap<string, EvidenceRecord>,
  snapshots: readonly MarketSnapshot[],
): MetricView {
  const record = records.get(metric.evidenceId);
  const payload = object(record?.rawPayload);
  const financial = record?.kind === "data" && record.source === "sec:company_facts";
  const candidate = financial ? object(object(payload?.metrics)?.[metric.label]) : undefined;
  const fact =
    candidate?.value === metric.value &&
    candidate.unit === metric.unit &&
    candidate.end === metric.asOf
      ? candidate
      : undefined;
  // Compute references identify inputs only; they do not establish the metric's subject.
  const ids =
    record?.kind === "compute" && Array.isArray(payload?.inputEvidenceIds)
      ? payload.inputEvidenceIds
      : [];
  const inputSymbols = ids.map((id: unknown) => {
    const input = typeof id === "string" ? records.get(id) : undefined;
    return input ? evidenceSymbol(input, snapshots) : undefined;
  });
  const computation = record?.kind === "compute" ? payload : undefined;
  const fy = fact?.fy;
  const fp = fact?.fp;
  return {
    ...metric,
    symbol: record ? evidenceSymbol(record, snapshots) : undefined,
    inputSymbols: [
      ...new Set(inputSymbols.filter((symbol): symbol is string => symbol !== undefined)),
    ],
    unknownInputs:
      record?.kind === "compute" &&
      (ids.length === 0 || inputSymbols.some((symbol) => symbol === undefined)),
    financial,
    start: date(financial ? fact?.start : computation?.from),
    end: date(financial ? fact?.end : computation?.to),
    fy: typeof fy === "number" && Number.isInteger(fy) && fy >= 1900 && fy <= 9999 ? fy : undefined,
    fp: typeof fp === "string" && /^(?:FY|Q[1-4]|H[12]|M[1-9]|M1[0-2])$/.test(fp) ? fp : undefined,
    filed: date(fact?.filed),
  };
}

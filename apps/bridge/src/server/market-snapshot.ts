import {
  type EvidenceRecord,
  type MarketSnapshot,
  type ReportBundle,
  citationsOf,
  marketSnapshotSchema,
} from "@anchor/shared";

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function optionalNumber(value: unknown, minimum?: number): number | undefined {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    (minimum === undefined || value >= minimum)
    ? value
    : undefined;
}

/** Project only the native Yahoo contract. Request title, response ticker and URL must agree. */
export function marketEvidenceSnapshot(record: EvidenceRecord): MarketSnapshot | undefined {
  if (record.kind !== "data" || !["yahoo:quote", "yahoo:price_history"].includes(record.source))
    return undefined;
  const payload = object(record.rawPayload);
  if (
    !payload ||
    typeof payload.ticker !== "string" ||
    typeof payload.asOf !== "string" ||
    payload.asOf !== record.asOf
  )
    return undefined;
  const symbol = payload.ticker;
  const history = record.source === "yahoo:price_history";
  const expectedTitle = `Yahoo Finance ${history ? "Price History: " : "Quote: "}${symbol}`;
  const expectedUrl = `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}${history ? "/history" : ""}`;
  if (
    record.title !== expectedTitle ||
    record.url !== expectedUrl ||
    payload.marketTimeKnown !== true ||
    payload.marketSymbolKnown !== true
  )
    return undefined;
  const base = {
    symbol,
    currency: payload.currency,
    asOf: payload.asOf,
    evidenceId: record.evidenceId,
  };
  let candidate: unknown;
  if (!history) {
    candidate = {
      ...base,
      kind: "quote",
      ...(typeof payload.shortName === "string" &&
      /^[\p{L}\p{N} .,&()\-]{1,200}$/u.test(payload.shortName)
        ? { name: payload.shortName }
        : {}),
      quote: {
        price: payload.price,
        changePercent: optionalNumber(payload.changePercent),
        marketCap: optionalNumber(payload.marketCap, 0),
        trailingPE: optionalNumber(payload.trailingPE),
        fiftyTwoWeekLow: optionalNumber(payload.fiftyTwoWeekLow, Number.MIN_VALUE),
        fiftyTwoWeekHigh: optionalNumber(payload.fiftyTwoWeekHigh, Number.MIN_VALUE),
      },
    };
  } else {
    if (
      payload.interval !== "1d" ||
      !Array.isArray(payload.dates) ||
      !Array.isArray(payload.closes) ||
      payload.dates.length !== payload.closes.length
    )
      return undefined;
    const end = payload.asOf.slice(0, 10);
    const start = new Date(`${end}T00:00:00Z`);
    if (!Number.isFinite(start.getTime())) return undefined;
    const month = start.getUTCMonth();
    start.setUTCFullYear(start.getUTCFullYear() - 1);
    if (start.getUTCMonth() !== month) start.setUTCDate(0);
    const earliest = start.toISOString().slice(0, 10);
    if (payload.dates.some((date) => typeof date !== "string")) return undefined;
    const closes: unknown[] = payload.closes;
    const field = (key: string, index: number, minimum: number) => {
      const values = payload[key];
      return Array.isArray(values) && values.length === closes.length
        ? optionalNumber(values[index], minimum)
        : undefined;
    };
    const series = payload.dates.flatMap((date: unknown, i: number) => {
      if (typeof date !== "string" || date < earliest || date > end) return [];
      return [
        {
          date,
          close: closes[i],
          open: field("opens", i, Number.MIN_VALUE),
          high: field("highs", i, Number.MIN_VALUE),
          low: field("lows", i, Number.MIN_VALUE),
          volume: field("volumes", i, 0),
        },
      ];
    });
    candidate = { ...base, kind: "history", series };
  }
  const parsed = marketSnapshotSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

export function frozenMarketSnapshots(bundle: ReportBundle): MarketSnapshot[] {
  if (!bundle.sessionId || bundle.audit.missingCitations.length) return [];
  const audit = citationsOf(bundle.markdown, bundle.frozenEvidence);
  if (audit.missingCitations.length) return [];
  return bundle.frozenEvidence
    .flatMap((record) => {
      if (
        record.sessionId !== bundle.sessionId ||
        !bundle.audit.validCitations.includes(record.evidenceId) ||
        !audit.validCitations.includes(record.evidenceId)
      )
        return [];
      const snapshot = marketEvidenceSnapshot(record);
      return snapshot ? [snapshot] : [];
    })
    .slice(-100);
}

import {
  type EvidenceRecord,
  type MarketSnapshot,
  type ReportBundle,
  citationsOf,
  marketSnapshotSchema,
} from "@anchor/shared";
import {
  CONTROLLED_PRICE_HISTORY_SOURCES,
  CONTROLLED_QUOTE_SOURCES,
} from "../mcp/providers/market-router.js";
import {
  type MarketProviderId,
  expectedMarketTitle,
  expectedMarketUrl,
} from "../mcp/providers/symbol-normalizer.js";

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

/** Project only controlled native market contracts. Request title, response ticker and URL must agree. */
export function marketEvidenceSnapshot(record: EvidenceRecord): MarketSnapshot | undefined {
  if (
    record.kind !== "data" ||
    (!CONTROLLED_QUOTE_SOURCES.has(record.source) &&
      !CONTROLLED_PRICE_HISTORY_SOURCES.has(record.source))
  )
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
  const history = CONTROLLED_PRICE_HISTORY_SOURCES.has(record.source);
  const provider = record.source.slice(0, record.source.indexOf(":")) as MarketProviderId;
  const kind = history ? "price_history" : "quote";
  let expectedTitle: string;
  let expectedUrl: string;
  try {
    expectedTitle = expectedMarketTitle(provider, kind, symbol);
    expectedUrl = expectedMarketUrl(provider, symbol, kind);
  } catch {
    return undefined;
  }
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
    const marketDate =
      typeof payload.marketDate === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(payload.marketDate) &&
      typeof payload.exchangeTimezone === "string"
        ? payload.marketDate
        : undefined;
    const end = marketDate ?? payload.asOf.slice(0, 10);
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
    const adjusted = object(payload.adjusted);
    let adjustedSeries: unknown[] | undefined;
    if (
      payload.priceBasis === "provider_close" &&
      adjusted?.priceBasis === "split_dividend_adjusted" &&
      adjusted.ticker === symbol &&
      adjusted.currency === payload.currency &&
      adjusted.interval === "1d" &&
      Array.isArray(adjusted.dates) &&
      Array.isArray(adjusted.closes) &&
      Array.isArray(adjusted.status) &&
      adjusted.dates.length === adjusted.closes.length &&
      adjusted.status.length === adjusted.dates.length
    ) {
      const adjustedCloses = adjusted.closes;
      const statuses = adjusted.status;
      const adjustedField = (key: string, i: number) => {
        const values = adjusted[key];
        return Array.isArray(values) && values.length === adjustedCloses.length
          ? optionalNumber(values[i], Number.MIN_VALUE)
          : undefined;
      };
      adjustedSeries = adjusted.dates.flatMap((date: unknown, i: number) => {
        if (typeof date !== "string" || date < earliest || date > end) return [];
        return [
          {
            date,
            close: adjustedCloses[i],
            status: statuses[i],
            open: adjustedField("opens", i),
            high: adjustedField("highs", i),
            low: adjustedField("lows", i),
          },
        ];
      });
    }
    const priceBasis =
      payload.priceBasis === "provider_close" || payload.priceBasis === "unadjusted"
        ? payload.priceBasis
        : undefined;
    candidate = {
      ...base,
      kind: "history",
      series,
      ...(priceBasis ? { priceBasis } : {}),
      ...(marketDate ? { marketDate } : {}),
      ...(adjustedSeries ? { adjustedSeries } : {}),
    };
    // An invalid optional adjusted series must not discard the existing quote chart.
    if (adjustedSeries && !marketSnapshotSchema.safeParse(candidate).success)
      candidate = {
        ...base,
        kind: "history",
        series,
        ...(priceBasis ? { priceBasis } : {}),
        ...(marketDate ? { marketDate } : {}),
      };
  }
  const parsed = marketSnapshotSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

export function frozenMarketSnapshots(bundle: ReportBundle): MarketSnapshot[] {
  if (!bundle.sessionId || bundle.audit.missingCitations.length) return [];
  const audit = citationsOf(bundle.markdown, bundle.frozenEvidence);
  if (audit.missingCitations.length) return [];
  const validSet = new Set(
    bundle.audit.validCitations.filter((id) => audit.validCitations.includes(id)),
  );
  // Collect price history evidence IDs transitively consumed by cited quant compute records.
  const transitiveHistoryIds = new Set<string>();
  for (const record of bundle.frozenEvidence) {
    if (
      record.sessionId !== bundle.sessionId ||
      record.kind !== "compute" ||
      !validSet.has(record.evidenceId)
    ) {
      continue;
    }
    const payload = record.rawPayload as Record<string, unknown> | null | undefined;
    if (Array.isArray(payload?.inputEvidenceIds)) {
      for (const id of payload.inputEvidenceIds) {
        if (typeof id === "string") transitiveHistoryIds.add(id);
      }
    }
    if (typeof payload?.riskPriceHistoryEvidenceId === "string") {
      transitiveHistoryIds.add(payload.riskPriceHistoryEvidenceId);
    }
  }
  return bundle.frozenEvidence
    .flatMap((record) => {
      if (record.sessionId !== bundle.sessionId) return [];
      const directlyCited = validSet.has(record.evidenceId);
      const transitivelyCitedHistory =
        !directlyCited &&
        record.kind === "data" &&
        CONTROLLED_PRICE_HISTORY_SOURCES.has(record.source) &&
        transitiveHistoryIds.has(record.evidenceId);
      if (!directlyCited && !transitivelyCitedHistory) return [];
      const snapshot = marketEvidenceSnapshot(record);
      return snapshot ? [snapshot] : [];
    })
    .slice(-100);
}

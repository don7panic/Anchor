import {
  type MarketQuoteResponse,
  type MarketSearchResponse,
  marketQuoteSchema,
  marketSearchResultSchema,
  marketSymbolSchema,
} from "@anchor/shared";
import { DataSourceError } from "../mcp/providers/data-source-error.js";
import { fetchRoutedQuote, searchRoutedInstruments } from "../mcp/providers/market-router.js";
import { isSameInstrument } from "../mcp/providers/symbol-normalizer.js";

export const MARKET_TIMEOUT_MS = 8_000;

/** Enforce the request deadline even if the upstream library is waiting in its queue. */
export async function withMarketDeadline<T>(
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new MarketTimeoutError());
          controller.abort();
        }, MARKET_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export class MarketTimeoutError extends Error {}

function isEmptySearchError(error: unknown): boolean {
  if (!(error instanceof DataSourceError)) return false;
  const message = error.message;
  const hasEmptyMarker =
    message.includes("returned no matching instruments") ||
    message.includes("未返回有效证券检索结果");
  if (!hasEmptyMarker) return false;
  // When multiple sources were attempted, treat as empty only if none failed with HTTP/network/timeout errors.
  return !/\b(?:HTTP\s+\d{3}|timed out|cancelled|aborted|ECONN|ENOTFOUND|fetch failed)\b/i.test(
    message,
  );
}

function sameInstrumentSafe(left: string, right: string): boolean {
  try {
    return isSameInstrument(left, right);
  } catch {
    return false;
  }
}

export async function searchMarket(
  query: string,
  signal: AbortSignal,
): Promise<MarketSearchResponse> {
  let routed: Awaited<ReturnType<typeof searchRoutedInstruments>>;
  try {
    routed = await searchRoutedInstruments(query, {
      signal,
      includeLocalAliases: true,
      count: 12,
    });
  } catch (error) {
    if (!signal.aborted && isEmptySearchError(error)) {
      return { results: [] };
    }
    throw error;
  }

  const results: MarketSearchResponse["results"] = [];
  const seen = new Set<string>();
  for (const item of routed.payload.results.slice(0, 12)) {
    const symbol = marketSymbolSchema.safeParse(item.symbol);
    if (!symbol.success || seen.has(symbol.data)) continue;
    // Invalid optional text must not suppress an otherwise valid instrument.
    const name = marketSearchResultSchema.shape.name.safeParse(item.name);
    const exchange = marketSearchResultSchema.shape.exchange.safeParse(item.exchange);
    results.push(
      marketSearchResultSchema.parse({
        symbol: symbol.data,
        ...(name.success ? { name: name.data } : {}),
        ...(exchange.success ? { exchange: exchange.data } : {}),
        ...(!routed.localAliasHit ? { provider: routed.provider } : {}),
      }),
    );
    seen.add(symbol.data);
  }
  return { results };
}

export async function getMarketQuote(
  symbol: string,
  signal: AbortSignal,
): Promise<MarketQuoteResponse> {
  const routed = await fetchRoutedQuote(symbol, { signal });
  const raw = routed.quote;
  if (!sameInstrumentSafe(raw.ticker, symbol) || !raw.marketSymbolKnown || !raw.marketTimeKnown) {
    return { symbol, quote: null };
  }
  const name = marketQuoteSchema.shape.name.safeParse(raw.shortName ?? raw.longName);
  const parsed = marketQuoteSchema.safeParse({
    symbol,
    ...(name.success ? { name: name.data } : {}),
    price: raw.price,
    currency: raw.currency,
    changePercent: raw.changePercent,
    asOf: raw.asOf,
    provider: routed.provider,
  });
  return { symbol, quote: parsed.success ? parsed.data : null };
}

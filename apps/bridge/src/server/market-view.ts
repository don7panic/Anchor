import {
  type MarketQuoteResponse,
  type MarketSearchResponse,
  marketQuoteSchema,
  marketSearchResultSchema,
  marketSymbolSchema,
} from "@anchor/shared";
import { fetchYahooQuote, searchYahooSymbols } from "../mcp/providers/yahoo.js";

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

export async function searchMarket(
  query: string,
  signal: AbortSignal,
): Promise<MarketSearchResponse> {
  const quotes = await searchYahooSymbols(query, signal);
  const results: MarketSearchResponse["results"] = [];
  const seen = new Set<string>();
  for (const value of quotes.slice(0, 12)) {
    if (!value || typeof value !== "object") continue;
    const row = value as Record<string, unknown>;
    if (row.isYahooFinance !== true) continue;
    const symbol = marketSymbolSchema.safeParse(row.symbol);
    if (!symbol.success || seen.has(symbol.data)) continue;
    // Invalid optional text must not suppress an otherwise valid instrument.
    const name = marketSearchResultSchema.shape.name.safeParse(row.shortname ?? row.longname);
    const exchange = marketSearchResultSchema.shape.exchange.safeParse(
      row.exchDisp ?? row.exchange,
    );
    results.push(
      marketSearchResultSchema.parse({
        symbol: symbol.data,
        ...(name.success ? { name: name.data } : {}),
        ...(exchange.success ? { exchange: exchange.data } : {}),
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
  const raw = await fetchYahooQuote(symbol, { signal });
  if (raw.ticker !== symbol || !raw.marketSymbolKnown || !raw.marketTimeKnown) {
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
  });
  return { symbol, quote: parsed.success ? parsed.data : null };
}

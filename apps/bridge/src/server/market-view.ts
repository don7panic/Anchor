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

const CN_SYMBOL_ALIASES: ReadonlyArray<{
  symbol: string;
  name: string;
  exchange: string;
  terms: readonly string[];
}> = [
  { symbol: "NVDA", name: "NVIDIA Corporation", exchange: "NASDAQ", terms: ["英伟达", "辉达"] },
  { symbol: "AAPL", name: "Apple Inc.", exchange: "NASDAQ", terms: ["苹果"] },
  { symbol: "MSFT", name: "Microsoft Corporation", exchange: "NASDAQ", terms: ["微软"] },
  { symbol: "GOOGL", name: "Alphabet Inc.", exchange: "NASDAQ", terms: ["谷歌", "字母表"] },
  { symbol: "AMZN", name: "Amazon.com Inc.", exchange: "NASDAQ", terms: ["亚马逊"] },
  { symbol: "META", name: "Meta Platforms Inc.", exchange: "NASDAQ", terms: ["脸书", "元宇宙"] },
  { symbol: "TSLA", name: "Tesla Inc.", exchange: "NASDAQ", terms: ["特斯拉"] },
  { symbol: "TSM", name: "Taiwan Semiconductor", exchange: "NYSE", terms: ["台积电"] },
  { symbol: "AVGO", name: "Broadcom Inc.", exchange: "NASDAQ", terms: ["博通"] },
  { symbol: "AMD", name: "Advanced Micro Devices", exchange: "NASDAQ", terms: ["超威", "超微"] },
  { symbol: "NFLX", name: "Netflix Inc.", exchange: "NASDAQ", terms: ["奈飞", "网飞"] },
  { symbol: "BRK-B", name: "Berkshire Hathaway", exchange: "NYSE", terms: ["伯克希尔", "巴菲特"] },
  { symbol: "0700.HK", name: "Tencent Holdings", exchange: "HKEX", terms: ["腾讯", "腾讯控股"] },
  { symbol: "9988.HK", name: "Alibaba Group", exchange: "HKEX", terms: ["阿里", "阿里巴巴"] },
  { symbol: "BABA", name: "Alibaba Group ADR", exchange: "NYSE", terms: ["阿里", "阿里巴巴"] },
  { symbol: "3690.HK", name: "Meituan", exchange: "HKEX", terms: ["美团"] },
  { symbol: "1810.HK", name: "Xiaomi Corp.", exchange: "HKEX", terms: ["小米", "小米集团"] },
  { symbol: "PDD", name: "PDD Holdings", exchange: "NASDAQ", terms: ["拼多多"] },
  { symbol: "9618.HK", name: "JD.com", exchange: "HKEX", terms: ["京东"] },
  { symbol: "JD", name: "JD.com ADR", exchange: "NASDAQ", terms: ["京东"] },
  { symbol: "1211.HK", name: "BYD Company", exchange: "HKEX", terms: ["比亚迪"] },
  { symbol: "9999.HK", name: "NetEase", exchange: "HKEX", terms: ["网易"] },
  { symbol: "9888.HK", name: "Baidu", exchange: "HKEX", terms: ["百度"] },
  { symbol: "0981.HK", name: "SMIC", exchange: "HKEX", terms: ["中芯国际", "中芯"] },
  { symbol: "9992.HK", name: "Pop Mart", exchange: "HKEX", terms: ["泡泡玛特"] },
  { symbol: "0388.HK", name: "HKEX", exchange: "HKEX", terms: ["港交所", "香港交易所"] },
  { symbol: "SPY", name: "SPDR S&P 500 ETF", exchange: "NYSE Arca", terms: ["标普", "标普500"] },
  {
    symbol: "QQQ",
    name: "Invesco QQQ Trust",
    exchange: "NASDAQ",
    terms: ["纳指", "纳指100", "纳斯达克"],
  },
  {
    symbol: "TLT",
    name: "iShares 20+ Year Treasury ETF",
    exchange: "NASDAQ",
    terms: ["美债", "长债"],
  },
  { symbol: "GLD", name: "SPDR Gold Shares", exchange: "NYSE Arca", terms: ["黄金"] },
  {
    symbol: "3033.HK",
    name: "CSOP Hang Seng TECH ETF",
    exchange: "HKEX",
    terms: ["恒生科技", "恒科"],
  },
];

function hasNonAscii(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) > 127) return true;
  }
  return false;
}

function matchChineseAliases(query: string): MarketSearchResponse["results"] {
  const q = query.trim();
  if (!hasNonAscii(q)) return [];
  const matches: MarketSearchResponse["results"] = [];
  for (const item of CN_SYMBOL_ALIASES) {
    if (item.terms.some((term) => term.includes(q) || q.includes(term))) {
      matches.push(
        marketSearchResultSchema.parse({
          symbol: item.symbol,
          name: item.name,
          exchange: item.exchange,
        }),
      );
    }
  }
  return matches.slice(0, 12);
}

export async function searchMarket(
  query: string,
  signal: AbortSignal,
): Promise<MarketSearchResponse> {
  const aliasMatches = matchChineseAliases(query);
  if (aliasMatches.length > 0) {
    return { results: aliasMatches };
  }
  let quotes: unknown[];
  try {
    quotes = await searchYahooSymbols(query, signal);
  } catch (error) {
    if (hasNonAscii(query)) {
      return { results: [] };
    }
    throw error;
  }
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

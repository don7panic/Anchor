import {
  type FreeMarketSource,
  type MarketSearchResult,
  marketSearchResultSchema,
} from "@anchor/shared";
import {
  type CnHkPriceHistoryOptions,
  type CnHkProviderOptions,
  EASTMONEY_SEARCH_SOURCE_URL,
  type EastmoneySearchOptions,
  fetchEastmoneyPriceHistory,
  fetchEastmoneyQuote,
  fetchTencentPriceHistory,
  fetchTencentQuote,
  searchEastmoneySymbols,
} from "./cn-hk-providers.js";
import {
  CRYPTO_REST_TIMEOUT_MS,
  type CryptoPriceHistoryOptions,
  type CryptoRestOptions,
  fetchBinancePriceHistory,
  fetchBinanceQuote,
  fetchOkxPriceHistory,
  fetchOkxQuote,
} from "./crypto-rest.js";
import { DataSourceError } from "./data-source-error.js";
import type { PerHostRateLimiter } from "./rate-limiter.js";
import { type SinaUsPriceHistoryOptions, fetchSinaUsPriceHistory } from "./sina-us.js";
import {
  type MarketProviderId,
  type NormalizedSymbol,
  expectedMarketTitle,
  normalizeSymbol,
} from "./symbol-normalizer.js";
import { fetchYahooInstruments } from "./yahoo-research.js";
import {
  type YahooFinanceClient,
  type YahooPriceHistoryOptions,
  type YahooPriceHistoryResult,
  type YahooPriceInterval,
  type YahooPriceRange,
  type YahooProviderOptions,
  type YahooQuoteResult,
  fetchYahooPriceHistory,
  fetchYahooQuote,
} from "./yahoo.js";

export type ConcreteMarketProvider = MarketProviderId;
export type MarketDataSource = "auto" | ConcreteMarketProvider;
export type QuoteDataSource = "auto" | "yahoo" | "tencent" | "eastmoney" | "okx" | "binance";
export type PriceHistoryDataSource = MarketDataSource;
export type InstrumentSearchSource = "auto" | "yahoo" | "eastmoney";

export const MARKET_DATA_SOURCES: readonly MarketDataSource[] = [
  "auto",
  "yahoo",
  "tencent",
  "sina",
  "eastmoney",
  "okx",
  "binance",
];

export const QUOTE_DATA_SOURCES: readonly QuoteDataSource[] = [
  "auto",
  "yahoo",
  "tencent",
  "eastmoney",
  "okx",
  "binance",
];

export const INSTRUMENT_SEARCH_SOURCES: readonly InstrumentSearchSource[] = [
  "auto",
  "yahoo",
  "eastmoney",
];

export const CONTROLLED_QUOTE_SOURCES: ReadonlySet<string> = new Set([
  "yahoo:quote",
  "tencent:quote",
  "eastmoney:quote",
  "okx:quote",
  "binance:quote",
]);

export const CONTROLLED_PRICE_HISTORY_SOURCES: ReadonlySet<string> = new Set([
  "yahoo:price_history",
  "tencent:price_history",
  "eastmoney:price_history",
  "sina:price_history",
  "okx:price_history",
  "binance:price_history",
]);

export const CONTROLLED_FIND_INSTRUMENT_SOURCES: ReadonlySet<string> = new Set([
  "yahoo:find_instrument",
  "eastmoney:find_instrument",
]);

export const FREE_MARKET_SOURCE_DESCRIPTORS: readonly FreeMarketSource[] = [
  {
    id: "tencent",
    name: "腾讯行情 (Tencent)",
    enabled: true,
    markets: ["A股", "港股"],
    capabilities: ["实时报价", "双列复权日线"],
    description: "免密钥沪深 A 股与港股实时报价及不复权/后复权日线（首选主源）。",
  },
  {
    id: "eastmoney",
    name: "东方财富 (Eastmoney)",
    enabled: true,
    markets: ["A股", "港股", "美股"],
    capabilities: [
      "实时报价",
      "双列复权K线",
      "中文搜索",
      "主力资金流",
      "核心财务与业绩预告",
      "官方公告列表",
    ],
    description:
      "免密钥沪深京 A 股与港股行情、多周期复权 K 线、中文检索、五档主力资金流、多期财务指标与业绩预告及官方公告列表。",
  },
  {
    id: "sina",
    name: "新浪财经 (Sina)",
    enabled: true,
    markets: ["美股"],
    capabilities: ["美股日线兜底"],
    description: "美股不复权日线免费兜底行情源（Yahoo 不可用时自动降级，不用于复权收益计算）。",
  },
  {
    id: "okx",
    name: "OKX 公开行情",
    enabled: true,
    markets: ["加密货币"],
    capabilities: ["实时报价", "历史K线"],
    description: "免密钥加密货币 USDT 现货公开报价与 K 线（3.5 秒超时快速降级）。",
  },
  {
    id: "binance",
    name: "Binance 公开行情",
    enabled: true,
    markets: ["加密货币"],
    capabilities: ["实时报价", "历史K线"],
    description: "免密钥加密货币 USDT 现货公开报价与多周期 K 线（OKX 不可用时自动兜底）。",
  },
];

export const CN_SYMBOL_ALIASES: ReadonlyArray<{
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

export interface FallbackAttempt {
  provider: ConcreteMarketProvider;
  ok: boolean;
  error?: string | undefined;
  status?: number | undefined;
}

export interface MarketRouterProviders {
  fetchYahooQuote?:
    | ((ticker: string, options?: YahooProviderOptions) => Promise<YahooQuoteResult>)
    | undefined;
  fetchYahooPriceHistory?:
    | ((ticker: string, options?: YahooPriceHistoryOptions) => Promise<YahooPriceHistoryResult>)
    | undefined;
  fetchYahooInstruments?: typeof fetchYahooInstruments | undefined;
  fetchTencentQuote?: typeof fetchTencentQuote | undefined;
  fetchTencentPriceHistory?: typeof fetchTencentPriceHistory | undefined;
  fetchEastmoneyQuote?: typeof fetchEastmoneyQuote | undefined;
  fetchEastmoneyPriceHistory?: typeof fetchEastmoneyPriceHistory | undefined;
  searchEastmoneySymbols?: typeof searchEastmoneySymbols | undefined;
  fetchSinaUsPriceHistory?: typeof fetchSinaUsPriceHistory | undefined;
  fetchOkxQuote?: typeof fetchOkxQuote | undefined;
  fetchOkxPriceHistory?: typeof fetchOkxPriceHistory | undefined;
  fetchBinanceQuote?: typeof fetchBinanceQuote | undefined;
  fetchBinancePriceHistory?: typeof fetchBinancePriceHistory | undefined;
}

export interface RoutedMarketBaseOptions {
  signal?: AbortSignal | undefined;
  now?: (() => Date) | undefined;
  client?: YahooFinanceClient | undefined;
  fetchImpl?: typeof fetch | undefined;
  rateLimiter?: PerHostRateLimiter | undefined;
  skipRateLimit?: boolean | undefined;
  minIntervalMs?: number | undefined;
  cryptoTimeoutMs?: number | undefined;
  providers?: MarketRouterProviders | undefined;
}

export interface RoutedQuoteOptions extends RoutedMarketBaseOptions {
  source?: QuoteDataSource | undefined;
}

export interface RoutedPriceHistoryOptions extends RoutedMarketBaseOptions {
  source?: PriceHistoryDataSource | undefined;
  range?: YahooPriceRange | undefined;
  interval?: YahooPriceInterval | undefined;
  parquetCacheDir?: string | null | undefined;
  parquetFreshnessMs?: number | undefined;
}

export interface RoutedInstrumentSearchOptions extends RoutedMarketBaseOptions {
  source?: InstrumentSearchSource | undefined;
  includeLocalAliases?: boolean | undefined;
  count?: number | undefined;
}

export interface RoutedQuoteResult {
  provider: ConcreteMarketProvider;
  source: `${ConcreteMarketProvider}:quote`;
  title: string;
  quote: YahooQuoteResult & { provider: ConcreteMarketProvider };
  attempts: readonly FallbackAttempt[];
}

export interface RoutedPriceHistoryResult {
  provider: ConcreteMarketProvider;
  source: `${ConcreteMarketProvider}:price_history`;
  title: string;
  history: YahooPriceHistoryResult & { provider: ConcreteMarketProvider };
  attempts: readonly FallbackAttempt[];
}

export interface RoutedInstrumentItem {
  symbol: string;
  name: string | null;
  exchange: string | null;
  quoteType: string | null;
}

export interface RoutedInstrumentSearchPayload {
  provider: "yahoo" | "eastmoney";
  query: string;
  results: RoutedInstrumentItem[];
  limit: number;
  collectedAt: string;
  asOf: string;
  asOfBasis: "collection_time";
  sourceUrl: string;
  gaps: string[];
}

export interface RoutedInstrumentSearchResult {
  provider: "yahoo" | "eastmoney";
  source: "yahoo:find_instrument" | "eastmoney:find_instrument";
  title: string;
  payload: RoutedInstrumentSearchPayload;
  localAliasHit?: boolean | undefined;
  attempts: readonly FallbackAttempt[];
}

const SIX_DIGIT_CODE_RE = /^\d{6}$/;
const CRYPTO_QUERY_RE = /^(?:[A-Z0-9]{2,10}[-/](?:USD|USDT)|[A-Z0-9]{2,10}USDT)$/i;
const EASTMONEY_HISTORY_INTERVALS = new Set<YahooPriceInterval>(["1d", "1wk", "1mo"]);
const CRYPTO_HISTORY_INTERVALS = new Set<YahooPriceInterval>(["1d", "1wk", "1mo"]);

export function hasNonAscii(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) > 127) return true;
  }
  return false;
}

export function matchChineseAliases(query: string): MarketSearchResult[] {
  const q = query.trim();
  if (!hasNonAscii(q)) return [];
  const matches: MarketSearchResult[] = [];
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

function assertNotAborted(signal: AbortSignal | undefined, source: string): void {
  if (!signal?.aborted) return;
  throw new DataSourceError({
    source,
    message: "Market data request was cancelled.",
    guidance: "请求已取消。",
    cause: signal.reason,
  });
}

async function withProviderTimeout<T>(
  outerSignal: AbortSignal | undefined,
  timeoutMs: number,
  provider: ConcreteMarketProvider,
  kind: "quote" | "price_history",
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const source = `${provider}:${kind}`;
  assertNotAborted(outerSignal, source);

  const controller = new AbortController();
  const onOuterAbort = () => {
    controller.abort(outerSignal?.reason);
  };
  outerSignal?.addEventListener("abort", onOuterAbort, { once: true });

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const timeoutError = new DataSourceError({
            source,
            message: `${provider} ${kind} timed out after ${timeoutMs}ms.`,
            guidance: `${provider} 响应超时（>${timeoutMs}ms），系统将自动尝试备用数据源。`,
          });
          controller.abort(timeoutError);
          reject(timeoutError);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    outerSignal?.removeEventListener("abort", onOuterAbort);
  }
}

function buildYahooOptions(options: RoutedMarketBaseOptions): YahooProviderOptions {
  return {
    ...(options.client !== undefined ? { client: options.client } : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  };
}

function buildCnHkOptions(options: RoutedMarketBaseOptions): CnHkProviderOptions {
  return {
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
    ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.rateLimiter !== undefined ? { rateLimiter: options.rateLimiter } : {}),
    ...(options.skipRateLimit !== undefined ? { skipRateLimit: options.skipRateLimit } : {}),
    ...(options.minIntervalMs !== undefined ? { minIntervalMs: options.minIntervalMs } : {}),
  };
}

function buildCryptoOptions(
  options: RoutedMarketBaseOptions,
  signal: AbortSignal,
  timeoutMs: number,
): CryptoRestOptions {
  return {
    timeoutMs,
    signal,
    ...(options.now !== undefined ? { now: options.now } : {}),
    ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.rateLimiter !== undefined ? { rateLimiter: options.rateLimiter } : {}),
    ...(options.skipRateLimit !== undefined ? { skipRateLimit: options.skipRateLimit } : {}),
    ...(options.minIntervalMs !== undefined ? { minIntervalMs: options.minIntervalMs } : {}),
  };
}

function resolveQuotePlan(
  normalized: NormalizedSymbol,
  source: QuoteDataSource,
): ConcreteMarketProvider[] {
  if (source !== "auto") {
    assertQuoteSourceSupported(normalized, source);
    return [source];
  }
  switch (normalized.market) {
    case "a_share":
      return normalized.providers.tencent !== null
        ? ["tencent", "eastmoney", "yahoo"]
        : ["eastmoney", "yahoo"];
    case "hk_equity":
      return ["tencent", "eastmoney", "yahoo"];
    case "us_equity":
      return ["yahoo"];
    case "crypto":
      return ["okx", "binance", "yahoo"];
    case "index_or_other":
      return ["yahoo"];
  }
}

function assertQuoteSourceSupported(
  normalized: NormalizedSymbol,
  provider: ConcreteMarketProvider,
): void {
  const source = `${provider}:quote`;
  switch (provider) {
    case "yahoo":
      return;
    case "tencent":
      if (normalized.providers.tencent === null) {
        throw new DataSourceError({
          source,
          message: `Tencent quote does not support symbol "${normalized.canonical}" (${normalized.market}).`,
          guidance:
            '腾讯行情仅支持沪深 A 股（不含北交所）与港股标的；如需查询美股、加密或指数，请使用 source="auto" 或 "yahoo"。',
        });
      }
      return;
    case "eastmoney":
      if (
        (normalized.market !== "a_share" && normalized.market !== "hk_equity") ||
        normalized.providers.eastmoneySecid === null
      ) {
        throw new DataSourceError({
          source,
          message: `Eastmoney quote does not support symbol "${normalized.canonical}" (${normalized.market}).`,
          guidance:
            '东方财富报价仅支持 A 股（沪深京）与港股标的；如需查询美股、加密或指数，请使用 source="auto" 或 "yahoo"。',
        });
      }
      return;
    case "okx":
    case "binance":
      if (normalized.market !== "crypto") {
        throw new DataSourceError({
          source,
          message: `${provider.toUpperCase()} quote only supports crypto symbols, received "${normalized.canonical}" (${normalized.market}).`,
          guidance: `${provider.toUpperCase()} 仅支持加密货币标的（例如 BTC-USD、ETH-USDT）。`,
        });
      }
      return;
    case "sina":
      throw new DataSourceError({
        source,
        message: `Sina does not support real-time quote lookup for "${normalized.canonical}".`,
        guidance:
          '新浪财经仅提供美股日线历史 K 线兜底，不支持实时报价；请使用 source="auto" 或 "yahoo"。',
      });
  }
}

function resolvePriceHistoryPlan(
  normalized: NormalizedSymbol,
  interval: YahooPriceInterval,
  source: PriceHistoryDataSource,
): ConcreteMarketProvider[] {
  if (source !== "auto") {
    assertPriceHistorySourceSupported(normalized, interval, source);
    return [source];
  }
  switch (normalized.market) {
    case "a_share":
      if (interval === "1d") {
        return normalized.providers.tencent !== null
          ? ["tencent", "eastmoney", "yahoo"]
          : ["eastmoney", "yahoo"];
      }
      if (EASTMONEY_HISTORY_INTERVALS.has(interval)) {
        return ["eastmoney", "yahoo"];
      }
      return ["yahoo"];
    case "hk_equity":
      if (interval === "1d") {
        return ["tencent", "eastmoney", "yahoo"];
      }
      if (EASTMONEY_HISTORY_INTERVALS.has(interval)) {
        return ["eastmoney", "yahoo"];
      }
      return ["yahoo"];
    case "us_equity":
      return interval === "1d" ? ["yahoo", "sina"] : ["yahoo"];
    case "crypto":
      if (interval === "1d") {
        return ["okx", "binance", "yahoo"];
      }
      if (CRYPTO_HISTORY_INTERVALS.has(interval)) {
        return ["binance", "yahoo"];
      }
      return ["yahoo"];
    case "index_or_other":
      return ["yahoo"];
  }
}

function assertPriceHistorySourceSupported(
  normalized: NormalizedSymbol,
  interval: YahooPriceInterval,
  provider: ConcreteMarketProvider,
): void {
  const source = `${provider}:price_history`;
  switch (provider) {
    case "yahoo":
      return;
    case "tencent":
      if (normalized.providers.tencent === null || interval !== "1d") {
        throw new DataSourceError({
          source,
          message: `Tencent price history only supports SH/SZ A-share and HK equity daily ("1d") bars, received "${normalized.canonical}" (${normalized.market}, interval="${interval}").`,
          guidance:
            '腾讯历史 K 线仅支持沪深 A 股（不含北交所）与港股日线（1d）；非日线或美股/加密请使用 source="auto" 或支持该周期的数据源。',
        });
      }
      return;
    case "eastmoney":
      if (
        (normalized.market !== "a_share" && normalized.market !== "hk_equity") ||
        normalized.providers.eastmoneySecid === null ||
        !EASTMONEY_HISTORY_INTERVALS.has(interval)
      ) {
        throw new DataSourceError({
          source,
          message: `Eastmoney price history only supports A-share and HK equity bars for 1d/1wk/1mo, received "${normalized.canonical}" (${normalized.market}, interval="${interval}").`,
          guidance: "东方财富历史 K 线仅支持 A 股（沪深京）与港股的 1d/1wk/1mo 周期。",
        });
      }
      return;
    case "sina":
      if (normalized.market !== "us_equity" || interval !== "1d") {
        throw new DataSourceError({
          source,
          message: `Sina price history only supports US equity daily ("1d") bars, received "${normalized.canonical}" (${normalized.market}, interval="${interval}").`,
          guidance: "新浪美股历史 K 线仅支持美股日线（1d）。",
        });
      }
      return;
    case "okx":
    case "binance":
      if (normalized.market !== "crypto" || !CRYPTO_HISTORY_INTERVALS.has(interval)) {
        throw new DataSourceError({
          source,
          message: `${provider.toUpperCase()} price history only supports crypto bars for 1d/1wk/1mo, received "${normalized.canonical}" (${normalized.market}, interval="${interval}").`,
          guidance: `${provider.toUpperCase()} 历史 K 线仅支持加密货币的 1d/1wk/1mo 周期。`,
        });
      }
      return;
  }
}

function aggregateFallbackError(
  kind: "quote" | "price_history" | "find_instrument",
  subject: string,
  attempts: readonly FallbackAttempt[],
  lastError: unknown,
): DataSourceError {
  if (attempts.length === 1 && lastError instanceof DataSourceError) {
    return lastError;
  }
  const trace = attempts.map((a) => `${a.provider}: ${a.error ?? "failed"}`).join("; ");
  const chain = attempts.map((a) => a.provider).join(" -> ");
  const lastProvider = attempts.at(-1)?.provider;
  const lastStatus = attempts.at(-1)?.status;
  return new DataSourceError({
    source: lastProvider ? `${lastProvider}:${kind}` : `market:${kind}`,
    message: `All market data sources failed for "${subject}" (${trace}).`,
    guidance: `已依次尝试 ${chain} 均失败，请检查标的代码、网络连接或稍后重试。`,
    ...(lastStatus !== undefined ? { status: lastStatus } : {}),
    cause: lastError,
  });
}

export async function fetchRoutedQuote(
  ticker: string,
  options: RoutedQuoteOptions = {},
): Promise<RoutedQuoteResult> {
  const source: QuoteDataSource = options.source ?? "auto";
  const normalized = normalizeSymbol(ticker);
  const plan = resolveQuotePlan(normalized, source);
  const providers = options.providers ?? {};
  const cryptoTimeoutMs = options.cryptoTimeoutMs ?? CRYPTO_REST_TIMEOUT_MS;

  const attempts: FallbackAttempt[] = [];
  let lastError: unknown;

  for (const provider of plan) {
    assertNotAborted(options.signal, `${provider}:quote`);
    try {
      let quote: YahooQuoteResult;
      switch (provider) {
        case "tencent": {
          const fn = providers.fetchTencentQuote ?? fetchTencentQuote;
          quote = await fn(normalized.canonical, buildCnHkOptions(options));
          break;
        }
        case "eastmoney": {
          const fn = providers.fetchEastmoneyQuote ?? fetchEastmoneyQuote;
          quote = await fn(normalized.canonical, buildCnHkOptions(options));
          break;
        }
        case "okx": {
          const fn = providers.fetchOkxQuote ?? fetchOkxQuote;
          quote = await withProviderTimeout(
            options.signal,
            cryptoTimeoutMs,
            "okx",
            "quote",
            (signal) =>
              fn(normalized.canonical, buildCryptoOptions(options, signal, cryptoTimeoutMs)),
          );
          break;
        }
        case "binance": {
          const fn = providers.fetchBinanceQuote ?? fetchBinanceQuote;
          quote = await withProviderTimeout(
            options.signal,
            cryptoTimeoutMs,
            "binance",
            "quote",
            (signal) =>
              fn(normalized.canonical, buildCryptoOptions(options, signal, cryptoTimeoutMs)),
          );
          break;
        }
        case "yahoo": {
          const fn = providers.fetchYahooQuote ?? fetchYahooQuote;
          quote = await fn(normalized.providers.yahoo, buildYahooOptions(options));
          break;
        }
        default:
          throw new DataSourceError({
            source: `${provider}:quote`,
            message: `Unsupported quote provider "${provider}".`,
            guidance: "不支持的行情数据源。",
          });
      }

      attempts.push({ provider, ok: true });
      const enriched: YahooQuoteResult & { provider: ConcreteMarketProvider } = {
        ...quote,
        provider,
      };
      return {
        provider,
        source: `${provider}:quote`,
        title: expectedMarketTitle(provider, "quote", enriched.ticker),
        quote: enriched,
        attempts,
      };
    } catch (error) {
      lastError = error;
      attempts.push({
        provider,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        status: error instanceof DataSourceError ? error.status : undefined,
      });
      if (options.signal?.aborted) {
        assertNotAborted(options.signal, `${provider}:quote`);
      }
    }
  }

  throw aggregateFallbackError("quote", normalized.canonical, attempts, lastError);
}

export async function fetchRoutedPriceHistory(
  ticker: string,
  options: RoutedPriceHistoryOptions = {},
): Promise<RoutedPriceHistoryResult> {
  const source: PriceHistoryDataSource = options.source ?? "auto";
  const interval: YahooPriceInterval = options.interval ?? "1d";
  const normalized = normalizeSymbol(ticker);
  const plan = resolvePriceHistoryPlan(normalized, interval, source);
  const providers = options.providers ?? {};
  const cryptoTimeoutMs = options.cryptoTimeoutMs ?? CRYPTO_REST_TIMEOUT_MS;

  const attempts: FallbackAttempt[] = [];
  let lastError: unknown;

  for (const provider of plan) {
    assertNotAborted(options.signal, `${provider}:price_history`);
    try {
      let history: YahooPriceHistoryResult;
      switch (provider) {
        case "tencent": {
          const fn = providers.fetchTencentPriceHistory ?? fetchTencentPriceHistory;
          const opts: CnHkPriceHistoryOptions = {
            ...buildCnHkOptions(options),
            ...(options.range !== undefined ? { range: options.range } : {}),
            interval,
            ...(options.parquetCacheDir !== undefined
              ? { parquetCacheDir: options.parquetCacheDir }
              : {}),
            ...(options.parquetFreshnessMs !== undefined
              ? { parquetFreshnessMs: options.parquetFreshnessMs }
              : {}),
          };
          history = await fn(normalized.canonical, opts);
          break;
        }
        case "eastmoney": {
          const fn = providers.fetchEastmoneyPriceHistory ?? fetchEastmoneyPriceHistory;
          const opts: CnHkPriceHistoryOptions = {
            ...buildCnHkOptions(options),
            ...(options.range !== undefined ? { range: options.range } : {}),
            interval,
            ...(options.parquetCacheDir !== undefined
              ? { parquetCacheDir: options.parquetCacheDir }
              : {}),
            ...(options.parquetFreshnessMs !== undefined
              ? { parquetFreshnessMs: options.parquetFreshnessMs }
              : {}),
          };
          history = await fn(normalized.canonical, opts);
          break;
        }
        case "sina": {
          const fn = providers.fetchSinaUsPriceHistory ?? fetchSinaUsPriceHistory;
          const opts: SinaUsPriceHistoryOptions = {
            ...buildCnHkOptions(options),
            ...(options.range !== undefined ? { range: options.range } : {}),
            interval,
            ...(options.parquetCacheDir !== undefined
              ? { parquetCacheDir: options.parquetCacheDir }
              : {}),
            ...(options.parquetFreshnessMs !== undefined
              ? { parquetFreshnessMs: options.parquetFreshnessMs }
              : {}),
          };
          history = await fn(normalized.canonical, opts);
          break;
        }
        case "okx": {
          const fn = providers.fetchOkxPriceHistory ?? fetchOkxPriceHistory;
          history = await withProviderTimeout(
            options.signal,
            cryptoTimeoutMs,
            "okx",
            "price_history",
            (signal) => {
              const opts: CryptoPriceHistoryOptions = {
                ...buildCryptoOptions(options, signal, cryptoTimeoutMs),
                ...(options.range !== undefined ? { range: options.range } : {}),
                interval,
                ...(options.parquetCacheDir !== undefined
                  ? { parquetCacheDir: options.parquetCacheDir }
                  : {}),
                ...(options.parquetFreshnessMs !== undefined
                  ? { parquetFreshnessMs: options.parquetFreshnessMs }
                  : {}),
              };
              return fn(normalized.canonical, opts);
            },
          );
          break;
        }
        case "binance": {
          const fn = providers.fetchBinancePriceHistory ?? fetchBinancePriceHistory;
          history = await withProviderTimeout(
            options.signal,
            cryptoTimeoutMs,
            "binance",
            "price_history",
            (signal) => {
              const opts: CryptoPriceHistoryOptions = {
                ...buildCryptoOptions(options, signal, cryptoTimeoutMs),
                ...(options.range !== undefined ? { range: options.range } : {}),
                interval,
                ...(options.parquetCacheDir !== undefined
                  ? { parquetCacheDir: options.parquetCacheDir }
                  : {}),
                ...(options.parquetFreshnessMs !== undefined
                  ? { parquetFreshnessMs: options.parquetFreshnessMs }
                  : {}),
              };
              return fn(normalized.canonical, opts);
            },
          );
          break;
        }
        case "yahoo": {
          const fn = providers.fetchYahooPriceHistory ?? fetchYahooPriceHistory;
          const opts: YahooPriceHistoryOptions = {
            ...buildYahooOptions(options),
            ...(options.range !== undefined ? { range: options.range } : {}),
            interval,
            ...(options.parquetCacheDir !== undefined
              ? { parquetCacheDir: options.parquetCacheDir }
              : {}),
            ...(options.parquetFreshnessMs !== undefined
              ? { parquetFreshnessMs: options.parquetFreshnessMs }
              : {}),
          };
          history = await fn(normalized.providers.yahoo, opts);
          break;
        }
      }

      attempts.push({ provider, ok: true });
      const enriched: YahooPriceHistoryResult & { provider: ConcreteMarketProvider } = {
        ...history,
        provider,
      };
      return {
        provider,
        source: `${provider}:price_history`,
        title: expectedMarketTitle(provider, "price_history", enriched.ticker),
        history: enriched,
        attempts,
      };
    } catch (error) {
      lastError = error;
      attempts.push({
        provider,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        status: error instanceof DataSourceError ? error.status : undefined,
      });
      if (options.signal?.aborted) {
        assertNotAborted(options.signal, `${provider}:price_history`);
      }
    }
  }

  throw aggregateFallbackError("price_history", normalized.canonical, attempts, lastError);
}

function resolveSearchPlan(
  query: string,
  source: InstrumentSearchSource,
): Array<"eastmoney" | "yahoo"> {
  if (source === "eastmoney") return ["eastmoney"];
  if (source === "yahoo") return ["yahoo"];
  const trimmed = query.trim();
  if (hasNonAscii(trimmed) || SIX_DIGIT_CODE_RE.test(trimmed)) {
    return ["eastmoney", "yahoo"];
  }
  if (trimmed.startsWith("^") || CRYPTO_QUERY_RE.test(trimmed)) {
    return ["yahoo"];
  }
  return ["yahoo", "eastmoney"];
}

export async function searchRoutedInstruments(
  query: string,
  options: RoutedInstrumentSearchOptions = {},
): Promise<RoutedInstrumentSearchResult> {
  const trimmed = query.trim();
  if (trimmed.length === 0) {
    throw new DataSourceError({
      source: "market:find_instrument",
      message: "Search query cannot be empty.",
      guidance: "请输入有效的标的关键词或代码。",
    });
  }

  const source: InstrumentSearchSource = options.source ?? "auto";
  const collectedAt = (options.now ?? (() => new Date()))().toISOString();
  const limit = Math.max(1, Math.min(12, Math.floor(options.count ?? 12)));

  if (source === "auto" && options.includeLocalAliases !== false && hasNonAscii(trimmed)) {
    const aliasMatches = matchChineseAliases(trimmed).slice(0, limit);
    if (aliasMatches.length > 0) {
      return {
        provider: "eastmoney",
        source: "eastmoney:find_instrument",
        title: "Eastmoney Instrument Search",
        localAliasHit: true,
        payload: {
          provider: "eastmoney",
          query: trimmed,
          results: aliasMatches.map((item) => ({
            symbol: item.symbol,
            name: item.name ?? null,
            exchange: item.exchange ?? null,
            quoteType: null,
          })),
          limit,
          collectedAt,
          asOf: collectedAt,
          asOfBasis: "collection_time",
          sourceUrl: EASTMONEY_SEARCH_SOURCE_URL,
          gaps: ["search_coverage_unknown"],
        },
        attempts: [],
      };
    }
  }

  const plan = resolveSearchPlan(trimmed, source);
  const providers = options.providers ?? {};
  const attempts: FallbackAttempt[] = [];
  let lastError: unknown;

  for (const provider of plan) {
    assertNotAborted(options.signal, `${provider}:find_instrument`);
    try {
      if (provider === "eastmoney") {
        const fn = providers.searchEastmoneySymbols ?? searchEastmoneySymbols;
        const eastmoneyOpts: EastmoneySearchOptions = {
          ...buildCnHkOptions(options),
          count: limit,
        };
        const items = await fn(trimmed, eastmoneyOpts);
        if (items.length === 0) {
          throw new DataSourceError({
            source: "eastmoney:find_instrument",
            message: `Eastmoney returned no matching instruments for "${trimmed}".`,
            guidance: "东方财富未返回有效证券检索结果；覆盖范围未知。",
          });
        }
        const gaps = ["search_coverage_unknown"];
        if (items.length >= limit) {
          gaps.push("result_limit");
        }
        attempts.push({ provider: "eastmoney", ok: true });
        return {
          provider: "eastmoney",
          source: "eastmoney:find_instrument",
          title: "Eastmoney Instrument Search",
          payload: {
            provider: "eastmoney",
            query: trimmed,
            results: items.slice(0, limit).map((item) => ({
              symbol: item.symbol,
              name: item.name ?? null,
              exchange: item.exchange ?? null,
              quoteType: null,
            })),
            limit,
            collectedAt,
            asOf: collectedAt,
            asOfBasis: "collection_time",
            sourceUrl: EASTMONEY_SEARCH_SOURCE_URL,
            gaps,
          },
          attempts,
        };
      }

      const fn = providers.fetchYahooInstruments ?? fetchYahooInstruments;
      const yahooPayload = await fn(trimmed, buildYahooOptions(options));
      attempts.push({ provider: "yahoo", ok: true });
      return {
        provider: "yahoo",
        source: "yahoo:find_instrument",
        title: "Yahoo Finance Instrument Search",
        payload: {
          provider: "yahoo",
          query: yahooPayload.query,
          results: yahooPayload.results,
          limit: yahooPayload.limit,
          collectedAt: yahooPayload.collectedAt,
          asOf: yahooPayload.asOf,
          asOfBasis: "collection_time",
          sourceUrl: yahooPayload.sourceUrl,
          gaps: yahooPayload.gaps,
        },
        attempts,
      };
    } catch (error) {
      lastError = error;
      attempts.push({
        provider,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        status: error instanceof DataSourceError ? error.status : undefined,
      });
      if (options.signal?.aborted) {
        assertNotAborted(options.signal, `${provider}:find_instrument`);
      }
    }
  }

  throw aggregateFallbackError("find_instrument", trimmed, attempts, lastError);
}

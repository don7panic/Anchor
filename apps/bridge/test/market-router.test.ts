import { freeMarketSourceSchema } from "@anchor/shared";
import { describe, expect, it, vi } from "vitest";
import type {
  CnHkPriceHistoryResult,
  CnHkQuoteResult,
} from "../src/mcp/providers/cn-hk-providers.js";
import type {
  CryptoPriceHistoryResult,
  CryptoQuoteResult,
} from "../src/mcp/providers/crypto-rest.js";
import { DataSourceError } from "../src/mcp/providers/data-source-error.js";
import {
  CONTROLLED_FIND_INSTRUMENT_SOURCES,
  CONTROLLED_PRICE_HISTORY_SOURCES,
  CONTROLLED_QUOTE_SOURCES,
  FREE_MARKET_SOURCE_DESCRIPTORS,
  fetchRoutedPriceHistory,
  fetchRoutedQuote,
  searchRoutedInstruments,
} from "../src/mcp/providers/market-router.js";
import type { SinaUsPriceHistoryResult } from "../src/mcp/providers/sina-us.js";
import type { YahooPriceHistoryResult, YahooQuoteResult } from "../src/mcp/providers/yahoo.js";

function makeCnHkHistory(
  provider: "tencent" | "eastmoney",
  ticker = "600519.SS",
): CnHkPriceHistoryResult {
  const sourceUrl =
    provider === "tencent"
      ? "https://gu.qq.com/sh600519"
      : "https://quote.eastmoney.com/sh600519.html";
  return {
    provider,
    ticker,
    upstreamSymbol: provider === "tencent" ? "sh600519" : "1.600519",
    range: "1mo",
    interval: "1d",
    currency: "CNY",
    dates: ["2026-12-18", "2026-12-19"],
    closes: [1500, 1515],
    opens: [1495, 1505],
    highs: [1510, 1520],
    lows: [1490, 1500],
    volumes: [1_200_000, 1_300_000],
    perYear: 252,
    priceBasis: "provider_close",
    volumeUnit: "shares",
    exchangeTimezone: "Asia/Shanghai",
    marketDate: "2026-12-19",
    instrumentType: "EQUITY",
    status: ["final", "provisional"],
    adjusted: {
      ticker,
      currency: "CNY",
      interval: "1d",
      perYear: 252,
      priceBasis: "split_dividend_adjusted",
      exchangeTimezone: "Asia/Shanghai",
      marketDate: "2026-12-19",
      instrumentType: "EQUITY",
      dates: ["2026-12-18", "2026-12-19"],
      closes: [1500, 1515],
      opens: [1495, 1505],
      highs: [1510, 1520],
      lows: [1490, 1500],
      status: ["final", "provisional"],
      coverage: {
        complete: null,
        missingAdjustedDates: [],
        excludedDates: [],
        missingObservationDates: [],
        possibleGapDates: [],
      },
    },
    marketTimeKnown: true,
    marketSymbolKnown: true,
    asOf: "2026-12-19T07:00:00.000Z",
    sourceUrl,
  };
}

function makeYahooHistory(ticker: string, currency = "USD"): YahooPriceHistoryResult {
  return {
    ticker,
    range: "1mo",
    interval: "1d",
    currency,
    dates: ["2026-12-18", "2026-12-19"],
    closes: [100, 102],
    opens: [99, 100],
    highs: [101, 103],
    lows: [98, 99.5],
    volumes: [5_000_000, 6_000_000],
    perYear: ticker.endsWith("-USD") ? 365 : 252,
    priceBasis: "provider_close",
    exchangeTimezone: ticker.endsWith("-USD") ? "UTC" : "America/New_York",
    marketDate: "2026-12-19",
    instrumentType: ticker.endsWith("-USD") ? "CRYPTOCURRENCY" : "EQUITY",
    status: ["final", "provisional"],
    adjusted: {
      ticker,
      currency,
      interval: "1d",
      perYear: ticker.endsWith("-USD") ? 365 : 252,
      priceBasis: "split_dividend_adjusted",
      exchangeTimezone: ticker.endsWith("-USD") ? "UTC" : "America/New_York",
      marketDate: "2026-12-19",
      instrumentType: ticker.endsWith("-USD") ? "CRYPTOCURRENCY" : "EQUITY",
      dates: ["2026-12-18", "2026-12-19"],
      closes: [100, 102],
      opens: [99, 100],
      highs: [101, 103],
      lows: [98, 99.5],
      status: ["final", "provisional"],
      coverage: {
        complete: null,
        missingAdjustedDates: [],
        excludedDates: [],
        missingObservationDates: [],
        possibleGapDates: [],
      },
    },
    marketTimeKnown: true,
    marketSymbolKnown: true,
    asOf: "2026-12-19T21:00:00.000Z",
    sourceUrl: `https://finance.yahoo.com/quote/${encodeURIComponent(ticker)}`,
  };
}

function makeSinaHistory(ticker = "AAPL"): SinaUsPriceHistoryResult {
  return {
    provider: "sina",
    ticker,
    upstreamSymbol: ticker,
    range: "1mo",
    interval: "1d",
    currency: "USD",
    dates: ["2026-12-18", "2026-12-19"],
    closes: [230, 232],
    opens: [229, 231],
    highs: [231, 233],
    lows: [228, 230],
    volumes: [30_000_000, 32_000_000],
    perYear: 252,
    priceBasis: "unadjusted",
    volumeUnit: "shares",
    exchangeTimezone: "America/New_York",
    marketDate: "2026-12-19",
    cutoffDate: "2026-12-19",
    cutoffClosed: true,
    instrumentType: "EQUITY",
    status: ["final", "provisional"],
    adjusted: undefined,
    marketTimeKnown: true,
    marketSymbolKnown: true,
    asOf: "2026-12-19T21:00:00.000Z",
    sourceUrl: `https://stock.finance.sina.com.cn/usstock/quotes/${ticker}.html`,
  };
}

function makeYahooQuote(ticker: string, currency = "USD"): YahooQuoteResult {
  return {
    ticker,
    shortName: ticker,
    longName: ticker,
    price: 95_000,
    currency,
    changePercent: 1.5,
    marketCap: null,
    marketTimeKnown: true,
    marketSymbolKnown: true,
    asOf: "2026-12-19T21:00:00.000Z",
    sourceUrl: `https://finance.yahoo.com/quote/${encodeURIComponent(ticker)}`,
  };
}

function makeCnHkQuote(provider: "tencent" | "eastmoney", ticker = "600519.SS"): CnHkQuoteResult {
  return {
    provider,
    ticker,
    upstreamSymbol: provider === "tencent" ? "sh600519" : "1.600519",
    shortName: "贵州茅台",
    longName: "贵州茅台",
    price: 1515,
    currency: "CNY",
    changePercent: 1.0,
    marketCap: 1_900_000_000_000,
    marketTimeKnown: true,
    marketSymbolKnown: true,
    asOf: "2026-12-19T07:00:00.000Z",
    sourceUrl:
      provider === "tencent"
        ? "https://gu.qq.com/sh600519"
        : "https://quote.eastmoney.com/sh600519.html",
  };
}

function makeCryptoQuote(provider: "okx" | "binance"): CryptoQuoteResult {
  return {
    provider,
    ticker: "BTC-USD",
    upstreamSymbol: provider === "okx" ? "BTC-USDT" : "BTCUSDT",
    shortName: "BTC-USDT",
    longName: "BTC-USDT",
    price: 95_120,
    currency: "USDT",
    changePercent: 2.1,
    marketCap: null,
    marketTimeKnown: true,
    marketSymbolKnown: true,
    asOf: "2026-12-19T21:00:00.000Z",
    sourceUrl:
      provider === "okx"
        ? "https://www.okx.com/trade-spot/btc-usdt"
        : "https://www.binance.com/en/trade/BTC_USDT",
  };
}

function makeCryptoHistory(provider: "okx" | "binance"): CryptoPriceHistoryResult {
  return {
    ...makeYahooHistory("BTC-USD", "USDT"),
    provider,
    upstreamSymbol: provider === "okx" ? "BTC-USDT" : "BTCUSDT",
    currency: "USDT",
    cutoffClosed: true,
    sourceUrl:
      provider === "okx"
        ? "https://www.okx.com/trade-spot/btc-usdt"
        : "https://www.binance.com/en/trade/BTC_USDT",
  };
}

describe("market-router controlled constants", () => {
  it("exports controlled source sets and valid free source descriptors", () => {
    expect([...CONTROLLED_QUOTE_SOURCES]).toEqual(
      expect.arrayContaining([
        "yahoo:quote",
        "tencent:quote",
        "eastmoney:quote",
        "okx:quote",
        "binance:quote",
      ]),
    );
    expect([...CONTROLLED_PRICE_HISTORY_SOURCES]).toEqual(
      expect.arrayContaining([
        "yahoo:price_history",
        "tencent:price_history",
        "eastmoney:price_history",
        "sina:price_history",
        "okx:price_history",
        "binance:price_history",
      ]),
    );
    expect([...CONTROLLED_FIND_INSTRUMENT_SOURCES]).toEqual(
      expect.arrayContaining(["yahoo:find_instrument", "eastmoney:find_instrument"]),
    );

    expect(FREE_MARKET_SOURCE_DESCRIPTORS.length).toBeGreaterThanOrEqual(5);
    for (const descriptor of FREE_MARKET_SOURCE_DESCRIPTORS) {
      expect(freeMarketSourceSchema.safeParse(descriptor).success).toBe(true);
    }
  });
});

describe("market-router fallback chains (MR-01 ~ MR-06)", () => {
  it("MR-01: routes A-share daily auto to tencent first, and skips tencent for BJ and non-daily", async () => {
    const tencentHistory = vi.fn(async () => makeCnHkHistory("tencent"));
    const eastmoneyHistory = vi.fn(async () => makeCnHkHistory("eastmoney", "830799.BJ"));
    const yahooHistory = vi.fn(async () => makeYahooHistory("600519.SS", "CNY"));

    const shResult = await fetchRoutedPriceHistory("600519.SH", {
      interval: "1d",
      providers: {
        fetchTencentPriceHistory: tencentHistory,
        fetchEastmoneyPriceHistory: eastmoneyHistory,
        fetchYahooPriceHistory: yahooHistory,
      },
    });
    expect(shResult.provider).toBe("tencent");
    expect(shResult.source).toBe("tencent:price_history");
    expect(shResult.history.provider).toBe("tencent");
    expect(tencentHistory).toHaveBeenCalledTimes(1);
    expect(eastmoneyHistory).not.toHaveBeenCalled();

    const bjResult = await fetchRoutedPriceHistory("830799.BJ", {
      interval: "1d",
      providers: {
        fetchTencentPriceHistory: tencentHistory,
        fetchEastmoneyPriceHistory: eastmoneyHistory,
        fetchYahooPriceHistory: yahooHistory,
      },
    });
    expect(bjResult.provider).toBe("eastmoney");
    expect(bjResult.source).toBe("eastmoney:price_history");
    expect(tencentHistory).toHaveBeenCalledTimes(1);
    expect(eastmoneyHistory).toHaveBeenCalledTimes(1);

    const weeklyResult = await fetchRoutedPriceHistory("600519.SH", {
      interval: "1wk",
      providers: {
        fetchTencentPriceHistory: tencentHistory,
        fetchEastmoneyPriceHistory: eastmoneyHistory,
        fetchYahooPriceHistory: yahooHistory,
      },
    });
    expect(weeklyResult.provider).toBe("eastmoney");
    expect(tencentHistory).toHaveBeenCalledTimes(1);
    expect(eastmoneyHistory).toHaveBeenCalledTimes(2);
  });

  it("MR-02: falls back tencent -> eastmoney -> yahoo for A-share daily history and quotes", async () => {
    const tencentFail = vi.fn(async () => {
      throw new DataSourceError({
        source: "tencent:price_history",
        message: "tencent timeout",
        guidance: "retry",
      });
    });
    const eastmoneyOk = vi.fn(async () => makeCnHkHistory("eastmoney"));
    const yahooOk = vi.fn(async () => makeYahooHistory("600519.SS", "CNY"));

    const secondHop = await fetchRoutedPriceHistory("600519.SH", {
      providers: {
        fetchTencentPriceHistory: tencentFail,
        fetchEastmoneyPriceHistory: eastmoneyOk,
        fetchYahooPriceHistory: yahooOk,
      },
    });
    expect(secondHop.provider).toBe("eastmoney");
    expect(secondHop.source).toBe("eastmoney:price_history");
    expect(secondHop.history.sourceUrl).toBe("https://quote.eastmoney.com/sh600519.html");
    expect(secondHop.attempts.map((a) => `${a.provider}:${a.ok}`)).toEqual([
      "tencent:false",
      "eastmoney:true",
    ]);

    const eastmoneyFail = vi.fn(async () => {
      throw new DataSourceError({
        source: "eastmoney:price_history",
        message: "eastmoney blocked",
        guidance: "retry",
      });
    });
    const thirdHop = await fetchRoutedPriceHistory("600519.SH", {
      providers: {
        fetchTencentPriceHistory: tencentFail,
        fetchEastmoneyPriceHistory: eastmoneyFail,
        fetchYahooPriceHistory: yahooOk,
      },
    });
    expect(thirdHop.provider).toBe("yahoo");
    expect(thirdHop.source).toBe("yahoo:price_history");
    expect(thirdHop.history.sourceUrl).toBe("https://finance.yahoo.com/quote/600519.SS");
    expect(thirdHop.attempts.map((a) => `${a.provider}:${a.ok}`)).toEqual([
      "tencent:false",
      "eastmoney:false",
      "yahoo:true",
    ]);

    const quoteHop = await fetchRoutedQuote("600519.SH", {
      providers: {
        fetchTencentQuote: vi.fn(async () => {
          throw new Error("tencent down");
        }),
        fetchEastmoneyQuote: vi.fn(async () => makeCnHkQuote("eastmoney")),
      },
    });
    expect(quoteHop.provider).toBe("eastmoney");
    expect(quoteHop.source).toBe("eastmoney:quote");
  });

  it("MR-03: falls back yahoo -> sina for US daily history on 429, but not for non-daily", async () => {
    const yahoo429 = vi.fn(async () => {
      throw new DataSourceError({
        source: "yahoo:price_history",
        message: "Yahoo rate limited (429)",
        guidance: "retry later",
        status: 429,
      });
    });
    const sinaOk = vi.fn(async () => makeSinaHistory("AAPL"));

    const daily = await fetchRoutedPriceHistory("AAPL", {
      interval: "1d",
      providers: {
        fetchYahooPriceHistory: yahoo429,
        fetchSinaUsPriceHistory: sinaOk,
      },
    });
    expect(daily.provider).toBe("sina");
    expect(daily.source).toBe("sina:price_history");
    expect(daily.history.priceBasis).toBe("unadjusted");
    expect(daily.history.adjusted).toBeUndefined();

    await expect(
      fetchRoutedPriceHistory("AAPL", {
        interval: "1wk",
        providers: {
          fetchYahooPriceHistory: yahoo429,
          fetchSinaUsPriceHistory: sinaOk,
        },
      }),
    ).rejects.toThrow(/Yahoo rate limited/);
    expect(sinaOk).toHaveBeenCalledTimes(1);
  });

  it("MR-04: falls back crypto okx (timeout) -> binance (error) -> yahoo, and honors outer AbortSignal", async () => {
    const okxHanging = vi.fn(
      (_ticker: string, opts?: { signal?: AbortSignal }) =>
        new Promise<CryptoQuoteResult>((_resolve, reject) => {
          opts?.signal?.addEventListener("abort", () => {
            reject(new Error("aborted by per-provider timeout"));
          });
        }),
    );
    const binanceFail = vi.fn(async () => {
      throw new DataSourceError({
        source: "binance:quote",
        message: "binance 451 geo-blocked",
        guidance: "retry",
        status: 451,
      });
    });
    const yahooOk = vi.fn(async () => makeYahooQuote("BTC-USD", "USD"));

    const start = Date.now();
    const result = await fetchRoutedQuote("BTC-USD", {
      cryptoTimeoutMs: 40,
      providers: {
        fetchOkxQuote: okxHanging,
        fetchBinanceQuote: binanceFail,
        fetchYahooQuote: yahooOk,
      },
    });
    const elapsed = Date.now() - start;

    expect(elapsed).toBeLessThan(1_000);
    expect(result.provider).toBe("yahoo");
    expect(result.source).toBe("yahoo:quote");
    expect(result.quote.currency).toBe("USD");
    expect(result.attempts.map((a) => `${a.provider}:${a.ok}`)).toEqual([
      "okx:false",
      "binance:false",
      "yahoo:true",
    ]);

    // Verify outer AbortSignal stops fallback immediately
    const outer = new AbortController();
    const yahooShouldNotRun = vi.fn(async () => makeYahooHistory("BTC-USD", "USD"));
    const okxAbortTrigger = vi.fn(async (): Promise<CryptoPriceHistoryResult> => {
      outer.abort(new Error("caller cancelled"));
      throw new Error("okx aborted");
    });

    await expect(
      fetchRoutedPriceHistory("BTC-USD", {
        signal: outer.signal,
        providers: {
          fetchOkxPriceHistory: okxAbortTrigger,
          fetchBinancePriceHistory: vi.fn(async () => makeCryptoHistory("binance")),
          fetchYahooPriceHistory: yahooShouldNotRun,
        },
      }),
    ).rejects.toBeInstanceOf(DataSourceError);
    expect(yahooShouldNotRun).not.toHaveBeenCalled();
  });

  it("MR-05: rejects explicit incompatible source without silent fallback", async () => {
    const yahooSpy = vi.fn(async () => makeYahooHistory("AAPL", "USD"));
    await expect(
      fetchRoutedPriceHistory("AAPL", {
        source: "tencent",
        providers: {
          fetchYahooPriceHistory: yahooSpy,
        },
      }),
    ).rejects.toBeInstanceOf(DataSourceError);
    expect(yahooSpy).not.toHaveBeenCalled();

    const eastmoneyFail = vi.fn(async () => {
      throw new DataSourceError({
        source: "eastmoney:quote",
        message: "eastmoney unavailable",
        guidance: "retry",
      });
    });
    const yahooQuoteSpy = vi.fn(async () => makeYahooQuote("600519.SS", "CNY"));
    await expect(
      fetchRoutedQuote("600519.SH", {
        source: "eastmoney",
        providers: {
          fetchEastmoneyQuote: eastmoneyFail,
          fetchYahooQuote: yahooQuoteSpy,
        },
      }),
    ).rejects.toThrow(/eastmoney unavailable/);
    expect(yahooQuoteSpy).not.toHaveBeenCalled();
  });

  it("MR-06: aggregates fallback trace into a single DataSourceError when all providers fail", async () => {
    await expect(
      fetchRoutedPriceHistory("600519.SH", {
        providers: {
          fetchTencentPriceHistory: vi.fn(async () => {
            throw new Error("tencent down");
          }),
          fetchEastmoneyPriceHistory: vi.fn(async () => {
            throw new Error("eastmoney 403");
          }),
          fetchYahooPriceHistory: vi.fn(async () => {
            throw new Error("yahoo 429");
          }),
        },
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(DataSourceError);
      const err = error as DataSourceError;
      expect(err.message).toContain("tencent: tencent down");
      expect(err.message).toContain("eastmoney: eastmoney 403");
      expect(err.message).toContain("yahoo: yahoo 429");
      expect(err.guidance).toContain("tencent -> eastmoney -> yahoo");
      return true;
    });
  });

  it("routes instrument search for Chinese, 6-digit, and English queries with explicit source isolation", async () => {
    // Local alias hit for Chinese query when enabled
    const aliasHit = await searchRoutedInstruments("腾讯", {
      includeLocalAliases: true,
    });
    expect(aliasHit.localAliasHit).toBe(true);
    expect(aliasHit.source).toBe("eastmoney:find_instrument");
    expect(aliasHit.payload.results[0]?.symbol).toBe("0700.HK");

    // 6-digit A-share code routes to eastmoney first
    const emSearch = vi.fn(async () => [
      { symbol: "600519.SS", name: "贵州茅台", exchange: "SSE" },
    ]);
    const yahooSearch = vi.fn(async () => ({
      query: "AAPL",
      results: [{ symbol: "AAPL", name: "Apple Inc.", exchange: "NASDAQ", quoteType: "EQUITY" }],
      limit: 12,
      collectedAt: "2026-12-19T00:00:00.000Z",
      asOf: "2026-12-19T00:00:00.000Z",
      asOfBasis: "collection_time" as const,
      sourceUrl: "https://finance.yahoo.com/lookup/",
      gaps: ["search_coverage_unknown"],
    }));

    const codeResult = await searchRoutedInstruments("600519", {
      includeLocalAliases: false,
      providers: {
        searchEastmoneySymbols: emSearch,
        fetchYahooInstruments: yahooSearch,
      },
    });
    expect(codeResult.provider).toBe("eastmoney");
    expect(codeResult.source).toBe("eastmoney:find_instrument");
    expect(codeResult.payload.sourceUrl).toBe("https://quote.eastmoney.com/center/");
    expect(codeResult.payload.results[0]?.symbol).toBe("600519.SS");
    expect(yahooSearch).not.toHaveBeenCalled();

    // English query routes to yahoo first
    const enResult = await searchRoutedInstruments("AAPL", {
      includeLocalAliases: false,
      providers: {
        searchEastmoneySymbols: emSearch,
        fetchYahooInstruments: yahooSearch,
      },
    });
    expect(enResult.provider).toBe("yahoo");
    expect(enResult.source).toBe("yahoo:find_instrument");
    expect(yahooSearch).toHaveBeenCalledTimes(1);

    // Explicit source="eastmoney" does not fall back to yahoo when empty
    await expect(
      searchRoutedInstruments("NONEXISTENT", {
        source: "eastmoney",
        includeLocalAliases: false,
        providers: {
          searchEastmoneySymbols: vi.fn(async () => []),
          fetchYahooInstruments: yahooSearch,
        },
      }),
    ).rejects.toBeInstanceOf(DataSourceError);
    expect(yahooSearch).toHaveBeenCalledTimes(1);
  });
});

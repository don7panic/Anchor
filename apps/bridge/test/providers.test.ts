import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { riskOf } from "../src/mcp/compute/risk.js";
import { align } from "../src/mcp/compute/series.js";
import { DataSourceError } from "../src/mcp/providers/data-source-error.js";
import { fetchYahooSummary } from "../src/mcp/providers/yahoo-summary.js";
import {
  type YahooFinanceClient,
  fetchYahooPriceHistory,
  fetchYahooQuote,
  searchYahooSymbols,
} from "../src/mcp/providers/yahoo.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeChartQuotes(count: number, startIso = "2025-01-01") {
  const start = Date.parse(`${startIso}T00:00:00Z`);
  return Array.from({ length: count }, (_, i) => {
    const close = 100 + i * 0.5 + (i % 3 === 0 ? -0.4 : 0.6);
    return {
      date: new Date(start + i * 86_400_000),
      open: close - 0.5,
      high: close + 1.0,
      low: close - 1.0,
      close,
      volume: 1_000_000 + i * 1000,
    };
  });
}

describe("providers/yahoo", () => {
  it("separates adjusted OHLC from provider prices and preserves gaps and session status", async () => {
    const row = (date: string, close: number | null, adjclose: number | null) => ({
      date: new Date(date),
      close,
      adjclose,
      open: 100,
      high: 120,
      low: 80,
      volume: 50,
    });
    const client: YahooFinanceClient = {
      quote: vi.fn(),
      chart: vi.fn().mockResolvedValue({
        meta: {
          symbol: "AAPL",
          currency: "USD",
          instrumentType: "EQUITY",
          exchangeTimezoneName: "America/New_York",
          dataGranularity: "1d",
          regularMarketTime: new Date("2025-07-09T15:00:00Z"),
          currentTradingPeriod: {
            regular: {
              start: new Date("2025-07-09T13:30:00Z"),
              end: new Date("2025-07-09T20:00:00Z"),
            },
          },
        },
        quotes: [
          row("2025-07-04T00:00:00Z", 100, 50), // July 3 at the exchange, before the holiday
          row("2025-07-07T13:30:00Z", 50, null),
          row("2025-07-08T13:30:00Z", null, null),
          row("2025-07-09T13:30:00Z", 51, 51),
        ],
      }),
    };
    const options = { client, now: () => new Date("2025-07-09T15:00:00Z") };
    const history = await fetchYahooPriceHistory("AAPL", options);
    expect(history.dates).toEqual(["2025-07-03", "2025-07-07", "2025-07-09"]);
    expect(history.closes).toEqual([100, 50, 51]);
    expect(history.status).toEqual(["final", "provisional", "incomplete"]);
    expect(history.adjusted).toMatchObject({
      dates: ["2025-07-03", "2025-07-07", "2025-07-08"],
      closes: [50, null, null],
      opens: [50, null, null],
      highs: [60, null, null],
      lows: [40, null, null],
      coverage: {
        complete: null,
        missingAdjustedDates: ["2025-07-07"],
        missingObservationDates: ["2025-07-08"],
        excludedDates: ["2025-07-09"],
        possibleGapDates: ["2025-07-04"],
      },
    });
    const delayed = await fetchYahooPriceHistory("AAPL", {
      ...options,
      now: () => new Date("2025-07-09T21:00:00Z"),
    });
    expect(delayed.adjusted?.dates).toEqual(history.adjusted?.dates);
    expect(delayed.status).toEqual(["final", "provisional", "incomplete"]);
    const chart = await client.chart("AAPL", { period1: "2025-07-01" });
    const nextMorning = () => new Date("2025-07-10T12:00:00Z");
    const stale = await fetchYahooPriceHistory("AAPL", { ...options, now: nextMorning });
    expect(stale.adjusted).toEqual(delayed.adjusted);
    expect(stale.status).toEqual(delayed.status);
    const nextPeriod = await fetchYahooPriceHistory("AAPL", {
      ...options,
      now: nextMorning,
      client: {
        ...client,
        chart: async () => ({
          ...chart,
          meta: {
            ...chart.meta,
            currentTradingPeriod: {
              regular: {
                start: new Date("2025-07-10T13:30:00Z"),
                end: new Date("2025-07-10T20:00:00Z"),
              },
            },
          },
          quotes: [...chart.quotes, row("2025-07-10T13:30:00Z", 52, 52)],
        }),
      },
    });
    expect(nextPeriod.adjusted?.dates).toEqual(delayed.adjusted?.dates);
    expect(nextPeriod.adjusted?.coverage.excludedDates).toEqual(["2025-07-09", "2025-07-10"]);
    expect(nextPeriod.status).toEqual(["final", "provisional", "unknown", "unknown"]);
    const closed = await fetchYahooPriceHistory("AAPL", {
      ...options,
      client: {
        ...client,
        chart: async () => ({
          ...chart,
          meta: { ...chart.meta, regularMarketTime: new Date("2025-07-09T20:00:00Z") },
        }),
      },
      now: () => new Date("2025-07-09T21:00:00Z"),
    });
    expect(closed.adjusted?.status).toEqual(["final", "final", "final", "provisional"]);
    expect(closed.adjusted?.closes.at(-1)).toBe(51);
    const futureCutoff = await fetchYahooPriceHistory("AAPL", {
      ...options,
      now: () => new Date("2025-07-09T14:59:00Z"),
    });
    expect(futureCutoff.adjusted?.dates).toEqual([]);
    expect(futureCutoff.adjusted?.coverage.excludedDates).toEqual([
      "2025-07-03",
      "2025-07-07",
      "2025-07-08",
      "2025-07-09",
    ]);
  });

  it.each([
    ["1d", 365],
    ["5d", 73],
    ["1wk", 52],
    ["1mo", 12],
    ["3mo", 4],
  ] as const)("uses %s crypto frequency (%s)", async (interval, perYear) => {
    const client: YahooFinanceClient = {
      quote: vi.fn(),
      chart: vi.fn().mockResolvedValue({
        meta: {
          symbol: "BTC-USD",
          instrumentType: "CRYPTOCURRENCY",
          exchangeTimezoneName: "UTC",
          currency: "USD",
        },
        quotes: makeChartQuotes(2).map((row) => ({ ...row, adjclose: row.close })),
      }),
    };
    const history = await fetchYahooPriceHistory("BTC-USD", {
      client,
      interval,
      now: () => new Date("2025-03-01"),
    });
    expect(history.perYear).toBe(perYear);
    expect(history.adjusted?.perYear).toBe(perYear);
    expect(history.adjusted?.coverage.complete).toBeNull();
  });

  it("limits symbol search and forwards cancellation to Yahoo market requests", async () => {
    const signal = new AbortController().signal;
    const quotes = [{ symbol: "AAPL", isYahooFinance: true }];
    const client: YahooFinanceClient = {
      search: vi.fn().mockResolvedValue({ quotes }),
      quote: vi.fn().mockResolvedValue({
        symbol: "AAPL",
        currency: "USD",
        regularMarketPrice: 12,
        regularMarketTime: new Date("2026-12-18T21:00:00Z"),
      }),
      chart: vi.fn(),
    };
    expect(await searchYahooSymbols("Apple", signal, client)).toEqual(quotes);
    expect(client.search).toHaveBeenCalledWith(
      "Apple",
      { quotesCount: 12, newsCount: 0 },
      { fetchOptions: { signal } },
    );
    await fetchYahooQuote("AAPL", { client, signal });
    expect(client.quote).toHaveBeenCalledWith("AAPL", {}, { fetchOptions: { signal } });
  });
  it("fetches and normalizes quote fields", async () => {
    const mockClient: YahooFinanceClient = {
      quote: vi.fn().mockResolvedValue({
        symbol: "AAPL",
        shortName: "Apple Inc.",
        longName: "Apple Inc.",
        regularMarketPrice: 225.4,
        currency: "USD",
        regularMarketChangePercent: 1.25,
        marketCap: 3_400_000_000_000,
        regularMarketTime: new Date("2026-12-18T21:00:00.000Z"),
      }),
      chart: vi.fn(),
    };

    const result = await fetchYahooQuote(" aapl ", { client: mockClient });
    expect(mockClient.quote).toHaveBeenCalledWith("AAPL");
    expect(result).toEqual({
      ticker: "AAPL",
      marketSymbolKnown: true,
      marketTimeKnown: true,
      shortName: "Apple Inc.",
      longName: "Apple Inc.",
      price: 225.4,
      currency: "USD",
      changePercent: 1.25,
      marketCap: 3_400_000_000_000,
      asOf: "2026-12-18T21:00:00.000Z",
      sourceUrl: "https://finance.yahoo.com/quote/AAPL",
    });
  });

  it("records explicit market identity and timestamp confirmation, including absent provider fields", async () => {
    const client: YahooFinanceClient = {
      quote: vi.fn().mockResolvedValue({ regularMarketPrice: 123, currency: "USD" }),
      chart: vi.fn().mockResolvedValue({ quotes: makeChartQuotes(2), meta: { currency: "USD" } }),
    };
    const now = () => new Date("2026-12-19T12:00:00Z");
    expect(await fetchYahooQuote("AAPL", { client, now })).toMatchObject({
      ticker: "AAPL",
      asOf: now().toISOString(),
      marketSymbolKnown: false,
      marketTimeKnown: false,
    });
    expect(await fetchYahooPriceHistory("AAPL", { client, now })).toMatchObject({
      ticker: "AAPL",
      marketSymbolKnown: false,
      marketTimeKnown: false,
    });
  });
  it("fetches price history strictly aligned with compute/series and compute/risk", async () => {
    const validQuotes = makeChartQuotes(30);
    const duplicateQuote = validQuotes[2];
    if (!duplicateQuote) {
      throw new Error("Expected fixture quote at index 2");
    }
    const mockClient: YahooFinanceClient = {
      quote: vi.fn(),
      chart: vi.fn().mockResolvedValue({
        meta: {
          symbol: "AAPL",
          currency: "USD",
          regularMarketTime: new Date("2026-12-18T21:00:00.000Z"),
        },
        quotes: [
          // Unsorted, duplicate date, null close, and non-positive close should be cleaned
          duplicateQuote,
          {
            date: new Date("2025-01-02T00:00:00Z"),
            open: 99,
            high: 101,
            low: 98,
            close: null,
            volume: 500,
          },
          {
            date: new Date("2025-01-03T00:00:00Z"),
            open: 0,
            high: 0,
            low: 0,
            close: 0,
            volume: 0,
          },
          ...validQuotes,
        ],
      }),
    };

    const history = await fetchYahooPriceHistory("AAPL", {
      range: "3mo",
      interval: "1d",
      client: mockClient,
      now: () => new Date("2026-12-19T00:00:00.000Z"),
    });

    expect(mockClient.chart).toHaveBeenCalledWith("AAPL", {
      period1: new Date("2026-09-19T00:00:00.000Z"),
      period2: new Date("2026-12-19T00:00:00.000Z"),
      interval: "1d",
    });
    expect(history.ticker).toBe("AAPL");
    expect(history).toMatchObject({ marketSymbolKnown: true, marketTimeKnown: true });
    expect(history.perYear).toBe(252);
    expect(history.dates).toHaveLength(30);
    expect(history.closes).toHaveLength(30);
    expect(history.opens).toHaveLength(30);
    expect(history.highs).toHaveLength(30);
    expect(history.lows).toHaveLength(30);
    expect(history.volumes).toHaveLength(30);
    expect(history.dates).toEqual([...history.dates].sort());
    expect(history.sourceUrl).toBe("https://finance.yahoo.com/quote/AAPL/history");

    const aligned = align([
      { label: history.ticker, dates: history.dates, values: history.closes },
    ]);
    expect("error" in aligned).toBe(false);

    const risk = riskOf({
      label: history.ticker,
      dates: history.dates,
      values: history.closes,
      perYear: history.perYear,
    });
    expect("error" in risk).toBe(false);
    if (!("error" in risk)) {
      expect(risk.returns).toBe(29);
      expect(risk.volatility_pct).not.toBeNull();
    }
  });

  it("normalizes Yahoo missing price, empty history, and HTTP 429/500 errors to DataSourceError", async () => {
    const missingPriceClient: YahooFinanceClient = {
      quote: vi.fn().mockResolvedValue({ symbol: "BAD" }),
      chart: vi.fn().mockResolvedValue({ quotes: [] }),
    };

    await expect(fetchYahooQuote("BAD", { client: missingPriceClient })).rejects.toMatchObject({
      name: "DataSourceError",
      code: "DATA_SOURCE_ERROR",
      source: "yahoo",
    });

    await expect(
      fetchYahooPriceHistory("BAD", { client: missingPriceClient }),
    ).rejects.toMatchObject({
      name: "DataSourceError",
      code: "DATA_SOURCE_ERROR",
      source: "yahoo",
    });

    const failingClient: YahooFinanceClient = {
      quote: vi
        .fn()
        .mockRejectedValue(Object.assign(new Error("Too Many Requests"), { status: 429 })),
      chart: vi.fn().mockRejectedValue(new Error("Upstream HTTP 500 error")),
    };

    await expect(fetchYahooQuote("AAPL", { client: failingClient })).rejects.toMatchObject({
      name: "DataSourceError",
      code: "DATA_SOURCE_ERROR",
      source: "yahoo",
      status: 429,
    });

    await expect(fetchYahooPriceHistory("AAPL", { client: failingClient })).rejects.toMatchObject({
      name: "DataSourceError",
      code: "DATA_SOURCE_ERROR",
      source: "yahoo",
      status: 500,
    });

    await expect(fetchYahooQuote("   ", { client: failingClient })).rejects.toBeInstanceOf(
      DataSourceError,
    );
  });

  it("caches 1d Yahoo price history to local Parquet without repeating chart calls", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "anchor-providers-parquet-"));
    try {
      const chartSpy = vi.fn().mockResolvedValue({
        meta: {
          symbol: "NVDA",
          currency: "USD",
          instrumentType: "EQUITY",
          exchangeTimezoneName: "America/New_York",
          dataGranularity: "1d",
          regularMarketTime: new Date("2025-01-31T21:00:00Z"),
        },
        quotes: makeChartQuotes(15).map((q) => ({ ...q, adjclose: q.close })),
      });
      const client: YahooFinanceClient = { quote: vi.fn(), chart: chartSpy };
      const now = () => new Date("2025-01-31T22:00:00Z");

      const first = await fetchYahooPriceHistory("NVDA", {
        range: "1mo",
        interval: "1d",
        client,
        parquetCacheDir: dir,
        now,
      });
      const second = await fetchYahooPriceHistory("NVDA", {
        range: "1mo",
        interval: "1d",
        client,
        parquetCacheDir: dir,
        now,
      });

      expect(chartSpy).toHaveBeenCalledTimes(1);
      expect(second.dates).toEqual(first.dates);
      expect(second.closes).toEqual(first.closes);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not report ETF fields or observedAt as missing for normal equity yahoo_profile", async () => {
    const result = await fetchYahooSummary("NVDA", "profile", {
      now: () => new Date("2026-12-21T20:00:00Z"),
      client: {
        quoteSummary: async () => ({
          price: {
            symbol: "NVDA",
            quoteType: "EQUITY",
            currency: "USD",
            regularMarketTime: new Date("2026-12-21T19:30:00Z"),
            shortName: "NVIDIA Corporation",
            longName: "NVIDIA Corporation",
            marketCap: 3_000_000_000_000,
          },
          assetProfile: {
            sector: "Technology",
            industry: "Semiconductors",
            country: "United States",
            fullTimeEmployees: 29600,
            longBusinessSummary: "GPU computing",
          },
          summaryProfile: {
            sector: "Technology",
            industry: "Semiconductors",
            country: "United States",
            fullTimeEmployees: 29600,
            longBusinessSummary: "GPU computing",
          },
          summaryDetail: {
            trailingPE: 45,
            forwardPE: 32,
            priceToSalesTrailing12Months: 25,
            beta: 1.6,
            marketCap: 3_000_000_000_000,
            dividendRate: 0.04,
            dividendYield: 0.0003,
            payoutRatio: 0.01,
            currency: "USD",
          },
          defaultKeyStatistics: {
            enterpriseValue: 2_980_000_000_000,
            forwardPE: 32,
            priceToBook: 40,
            enterpriseToRevenue: 25,
            enterpriseToEbitda: 38,
            trailingEps: 2.95,
            forwardEps: 4.15,
            bookValue: 3.3,
            beta: 1.6,
            pegRatio: 1.1,
            sharesOutstanding: 24_500_000_000,
            floatShares: 23_500_000_000,
            profitMargins: 0.55,
            earningsQuarterlyGrowth: 0.85,
            lastFiscalYearEnd: new Date("2026-01-25"),
            nextFiscalYearEnd: new Date("2027-01-25"),
            mostRecentQuarter: new Date("2026-10-25"),
          },
          financialData: {
            totalCash: 38_000_000_000,
            totalDebt: 10_000_000_000,
            totalRevenue: 118_000_000_000,
            ebitda: 78_000_000_000,
            grossProfits: 88_000_000_000,
            freeCashflow: 55_000_000_000,
            operatingCashflow: 60_000_000_000,
            debtToEquity: 15.2,
            currentRatio: 4.1,
            quickRatio: 3.4,
            grossMargins: 0.75,
            operatingMargins: 0.62,
            profitMargins: 0.55,
            returnOnAssets: 0.48,
            returnOnEquity: 0.95,
            revenueGrowth: 0.94,
            earningsGrowth: 1.05,
            financialCurrency: "USD",
          },
        }),
      },
    });

    expect(result.coverage.missing).toEqual([
      "financialData.reportingPeriod",
      "defaultKeyStatistics.currency",
    ]);
  });
});

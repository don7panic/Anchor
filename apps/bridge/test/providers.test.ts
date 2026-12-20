import { afterEach, describe, expect, it, vi } from "vitest";
import { riskOf } from "../src/mcp/compute/risk.js";
import { align } from "../src/mcp/compute/series.js";
import {
  DataSourceError,
  SecRateLimiter,
  fetchSecCompanyFacts,
  fetchSecFilings,
} from "../src/mcp/providers/sec-edgar.js";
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
});

describe("providers/sec-edgar", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("TC-MCP-05 (1): rejects missing or non-compliant User-Agent before issuing any fetch", async () => {
    const fetchMock = vi.fn();

    for (const invalidUa of [undefined, "", "   ", "Anchor\r\nInject: 1", "Mozilla/5.0"]) {
      await expect(
        fetchSecFilings("AAPL", {
          userAgent: invalidUa,
          fetchImpl: fetchMock,
        }),
      ).rejects.toMatchObject({
        name: "DataSourceError",
        code: "DATA_SOURCE_ERROR",
        source: "sec-edgar",
      });
    }

    await expect(fetchSecFilings("AAPL", { fetchImpl: fetchMock })).rejects.toThrow(
      /User-Agent|数据源设置/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("TC-MCP-05 (2): attaches User-Agent header and enforces <= 8 req/s rate limit across 12 concurrent calls", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() - 60_000);

    const userAgent = "AnchorResearch ops@example.com";
    const callTimestamps: number[] = [];
    const seenUserAgents: string[] = [];

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      callTimestamps.push(Date.now());
      const headers = new Headers(init?.headers);
      seenUserAgents.push(headers.get("User-Agent") ?? "");

      const url = String(input);
      if (url.endsWith("company_tickers.json")) {
        return jsonResponse({
          "0": { cik_str: 320193, ticker: "AAPL", title: "Apple Inc." },
        });
      }
      return jsonResponse({
        cik: "0000320193",
        name: "Apple Inc.",
        tickers: ["AAPL"],
        filings: {
          recent: {
            accessionNumber: ["0000320193-25-000001"],
            filingDate: ["2025-11-01"],
            reportDate: ["2025-09-27"],
            form: ["10-K"],
            primaryDocument: ["aapl-20250927.htm"],
            primaryDocDescription: ["10-K"],
          },
        },
      });
    });

    // Trigger 12 concurrent sec_filings requests within 50ms
    const pending = Array.from(
      { length: 12 },
      (_, idx) =>
        new Promise<Awaited<ReturnType<typeof fetchSecFilings>>>((resolve, reject) => {
          setTimeout(() => {
            fetchSecFilings("AAPL", {
              userAgent,
              fetchImpl: fetchMock,
            }).then(resolve, reject);
          }, idx * 4);
        }),
    );

    // Advance virtual clock smoothly so rate limiter drains all 12 calls
    for (let step = 0; step < 30; step++) {
      await vi.advanceTimersByTimeAsync(100);
    }

    const results = await Promise.all(pending);
    expect(results).toHaveLength(12);
    // 1 company_tickers.json (deduped + cached) + 12 submissions calls = 13 fetches
    expect(fetchMock).toHaveBeenCalledTimes(13);
    expect(seenUserAgents.every((ua) => ua === userAgent)).toBe(true);

    // Assert every continuous 1000ms window contains at most 8 outbound fetch calls
    for (const start of callTimestamps) {
      const inWindow = callTimestamps.filter((ts) => ts >= start && ts <= start + 1000);
      expect(inWindow.length).toBeLessThanOrEqual(8);
    }
  });

  it("enforces <= 8 req/s with injected virtual clock on SecRateLimiter", async () => {
    let virtualNow = 10_000;
    const limiter = new SecRateLimiter({
      maxPerWindow: 8,
      windowMs: 1000,
      now: () => virtualNow,
      sleep: async (ms) => {
        virtualNow += ms;
      },
    });

    const stamps: number[] = [];
    await Promise.all(
      Array.from({ length: 20 }, async () => {
        await limiter.acquire();
        stamps.push(virtualNow);
      }),
    );

    expect(stamps).toHaveLength(20);
    for (const start of stamps) {
      const windowEnd = start + 1000;
      const count = stamps.filter((t) => t >= start && t <= windowEnd).length;
      expect(count).toBeLessThanOrEqual(8);
    }
  });

  it("resolves ticker to CIK with in-memory cache and parses companyfacts + filings", async () => {
    const userAgent = "AnchorResearch ops@example.com";
    const tickerCache = new Map();
    const limiter = new SecRateLimiter({
      maxPerWindow: 8,
      windowMs: 1000,
      now: () => 0,
      sleep: async () => {},
    });

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://www.sec.gov/files/company_tickers.json") {
        return jsonResponse({
          "0": { cik_str: 320193, ticker: "AAPL", title: "Apple Inc." },
        });
      }
      if (url === "https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json") {
        return jsonResponse({
          cik: 320193,
          entityName: "Apple Inc.",
          facts: {
            "us-gaap": {
              RevenueFromContractWithCustomerExcludingAssessedTax: {
                label: "Revenue",
                units: {
                  USD: [
                    {
                      start: "2024-09-29",
                      end: "2024-12-28",
                      val: 124_300_000_000,
                      accn: "0000320193-25-000008",
                      fy: 2025,
                      fp: "Q1",
                      form: "10-Q",
                      filed: "2025-01-31",
                    },
                    {
                      start: "2023-10-01",
                      end: "2024-09-28",
                      val: 391_035_000_000,
                      accn: "0000320193-24-000123",
                      fy: 2024,
                      fp: "FY",
                      form: "10-K",
                      filed: "2024-11-01",
                    },
                  ],
                },
              },
              NetIncomeLoss: {
                label: "Net Income",
                units: {
                  USD: [
                    {
                      end: "2024-09-28",
                      val: 93_736_000_000,
                      accn: "0000320193-24-000123",
                      fy: 2024,
                      fp: "FY",
                      form: "10-K",
                      filed: "2024-11-01",
                    },
                  ],
                },
              },
              NetCashProvidedByUsedInOperatingActivities: {
                label: "Operating Cash Flow",
                units: {
                  USD: [
                    {
                      end: "2024-09-28",
                      val: 118_254_000_000,
                      accn: "0000320193-24-000123",
                      fy: 2024,
                      fp: "FY",
                      form: "10-K",
                      filed: "2024-11-01",
                    },
                  ],
                },
              },
              PaymentsToAcquirePropertyPlantAndEquipment: {
                label: "CapEx",
                units: {
                  USD: [
                    {
                      end: "2024-09-28",
                      val: 9_447_000_000,
                      accn: "0000320193-24-000123",
                      fy: 2024,
                      fp: "FY",
                      form: "10-K",
                      filed: "2024-11-01",
                    },
                  ],
                },
              },
              LongTermDebt: {
                label: "Total Long-Term Debt",
                units: {
                  USD: [
                    {
                      end: "2024-12-28",
                      val: 96_800_000_000,
                      accn: "0000320193-25-000008",
                      fy: 2025,
                      fp: "Q1",
                      form: "10-Q",
                      filed: "2025-01-31",
                    },
                  ],
                },
              },
              CashAndCashEquivalentsAtCarryingValue: {
                label: "Cash",
                units: {
                  USD: [
                    {
                      end: "2024-12-28",
                      val: 30_299_000_000,
                      accn: "0000320193-25-000008",
                      fy: 2025,
                      fp: "Q1",
                      form: "10-Q",
                      filed: "2025-01-31",
                    },
                  ],
                },
              },
            },
          },
        });
      }
      if (url === "https://data.sec.gov/submissions/CIK0000320193.json") {
        return jsonResponse({
          cik: "0000320193",
          name: "Apple Inc.",
          tickers: ["AAPL"],
          filings: {
            recent: {
              accessionNumber: [
                "0000320193-25-000010",
                "0000320193-25-000008",
                "0000320193-24-000123",
                "0000320193-24-000100",
              ],
              filingDate: ["2025-02-10", "2025-01-31", "2024-11-01", "2024-10-15"],
              reportDate: ["2025-02-10", "2024-12-28", "2024-09-28", "2024-10-15"],
              form: ["4", "10-Q", "10-K", "8-K"],
              primaryDocument: ["form4.xml", "aapl-20241228.htm", "aapl-20240928.htm", ""],
              primaryDocDescription: ["4", "10-Q", "10-K", "8-K"],
            },
          },
        });
      }
      return jsonResponse({}, 404);
    });

    const facts = await fetchSecCompanyFacts("aapl", {
      userAgent,
      fetchImpl: fetchMock,
      rateLimiter: limiter,
      tickerCache,
    });

    expect(facts.cik).toBe("0000320193");
    expect(facts.ticker).toBe("AAPL");
    expect(facts.entityName).toBe("Apple Inc.");
    expect(facts.sourceUrl).toBe("https://www.sec.gov/edgar/browse/?CIK=0000320193");
    expect(facts.apiUrl).toBe("https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json");
    // Annual 10-K preferred over 10-Q for flow metric (revenue)
    expect(facts.metrics.revenue?.value).toBe(391_035_000_000);
    expect(facts.metrics.revenue?.form).toBe("10-K");
    expect(facts.metrics.revenue?.sourceUrl).toBe(
      "https://www.sec.gov/Archives/edgar/data/320193/000032019324000123/0000320193-24-000123-index.htm",
    );
    expect(facts.metrics.netIncome?.value).toBe(93_736_000_000);
    expect(facts.metrics.operatingCashFlow?.value).toBe(118_254_000_000);
    expect(facts.metrics.capex?.value).toBe(9_447_000_000);
    expect(facts.metrics.totalDebt?.value).toBe(96_800_000_000);
    expect(facts.metrics.cash?.value).toBe(30_299_000_000);

    // Second call uses in-memory ticker cache (no second company_tickers.json fetch)
    const filings = await fetchSecFilings("AAPL", {
      userAgent,
      fetchImpl: fetchMock,
      rateLimiter: limiter,
      tickerCache,
      limit: 5,
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(filings.filings).toHaveLength(3); // Form 4 filtered out
    expect(filings.filings[0]).toEqual({
      accessionNumber: "0000320193-25-000008",
      form: "10-Q",
      filingDate: "2025-01-31",
      reportDate: "2024-12-28",
      primaryDocument: "aapl-20241228.htm",
      description: "10-Q",
      url: "https://www.sec.gov/Archives/edgar/data/320193/000032019325000008/aapl-20241228.htm",
    });
    expect(filings.filings[2]?.url).toBe(
      "https://www.sec.gov/Archives/edgar/data/320193/000032019324000100/0000320193-24-000100-index.htm",
    );

    // Direct CIK bypasses company_tickers.json even with empty cache
    const directMock = vi.fn().mockResolvedValue(
      jsonResponse({
        cik: "0000320193",
        name: "Apple Inc.",
        tickers: ["AAPL"],
        filings: { recent: { accessionNumber: [], filingDate: [], form: [] } },
      }),
    );
    const directRes = await fetchSecFilings("320193", {
      userAgent,
      fetchImpl: directMock,
      rateLimiter: limiter,
    });
    expect(directRes.cik).toBe("0000320193");
    expect(directMock).toHaveBeenCalledTimes(1);
    expect(directMock).toHaveBeenCalledWith(
      "https://data.sec.gov/submissions/CIK0000320193.json",
      expect.any(Object),
    );
  });

  it("normalizes HTTP 429, 500, 403, unknown ticker, and network errors to DataSourceError", async () => {
    const userAgent = "AnchorResearch ops@example.com";
    const limiter = new SecRateLimiter({
      maxPerWindow: 100,
      windowMs: 1000,
      now: () => 0,
      sleep: async () => {},
    });

    const fetch429 = vi.fn().mockResolvedValue(jsonResponse({ error: "rate limit" }, 429));
    await expect(
      fetchSecFilings("0000320193", { userAgent, fetchImpl: fetch429, rateLimiter: limiter }),
    ).rejects.toMatchObject({
      name: "DataSourceError",
      code: "DATA_SOURCE_ERROR",
      source: "sec-edgar",
      status: 429,
    });

    const fetch500 = vi.fn().mockResolvedValue(jsonResponse({ error: "internal" }, 500));
    await expect(
      fetchSecCompanyFacts("0000320193", { userAgent, fetchImpl: fetch500, rateLimiter: limiter }),
    ).rejects.toMatchObject({
      name: "DataSourceError",
      code: "DATA_SOURCE_ERROR",
      source: "sec-edgar",
      status: 500,
    });

    const fetch403 = vi.fn().mockResolvedValue(jsonResponse({ error: "forbidden" }, 403));
    await expect(
      fetchSecFilings("0000320193", { userAgent, fetchImpl: fetch403, rateLimiter: limiter }),
    ).rejects.toMatchObject({
      name: "DataSourceError",
      code: "DATA_SOURCE_ERROR",
      source: "sec-edgar",
      status: 403,
    });

    const fetchUnknownTicker = vi.fn().mockResolvedValue(
      jsonResponse({
        "0": { cik_str: 320193, ticker: "AAPL", title: "Apple Inc." },
      }),
    );
    await expect(
      fetchSecFilings("NOPE", {
        userAgent,
        fetchImpl: fetchUnknownTicker,
        rateLimiter: limiter,
      }),
    ).rejects.toMatchObject({
      name: "DataSourceError",
      code: "DATA_SOURCE_ERROR",
      source: "sec-edgar",
      status: 404,
    });

    const fetchNetworkErr = vi.fn().mockRejectedValue(new Error("ECONNRESET"));
    await expect(
      fetchSecCompanyFacts("0000320193", {
        userAgent,
        fetchImpl: fetchNetworkErr,
        rateLimiter: limiter,
      }),
    ).rejects.toMatchObject({
      name: "DataSourceError",
      code: "DATA_SOURCE_ERROR",
      source: "sec-edgar",
    });
  });
});

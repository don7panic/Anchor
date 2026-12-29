import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CRYPTO_REST_TIMEOUT_MS,
  fetchBinancePriceHistory,
  fetchBinanceQuote,
  fetchOkxPriceHistory,
  fetchOkxQuote,
} from "../src/mcp/providers/crypto-rest.js";
import { DataSourceError } from "../src/mcp/providers/data-source-error.js";
import { ParquetPriceStore } from "../src/mcp/providers/parquet-price-store.js";
import { PerHostRateLimiter } from "../src/mcp/providers/rate-limiter.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "anchor-crypto-rest-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeOkxCandle(
  isoDate: string,
  close: number,
  confirm: "0" | "1" = "1",
  open = close - 100,
  high = close + 200,
  low = close - 250,
  vol = 1234.5,
): string[] {
  const ts = Date.parse(`${isoDate}T00:00:00.000Z`);
  return [
    String(ts),
    String(open),
    String(high),
    String(low),
    String(close),
    String(vol),
    "0",
    "0",
    confirm,
  ];
}

function makeBinanceKline(
  isoDate: string,
  close: number,
  closeTimeMs?: number,
  open = close - 50,
  high = close + 150,
  low = close - 180,
  vol = 987.6,
): unknown[] {
  const openTimeMs = Date.parse(`${isoDate}T00:00:00.000Z`);
  const resolvedCloseTimeMs = closeTimeMs ?? openTimeMs + 86_400_000 - 1;
  return [
    openTimeMs,
    String(open),
    String(high),
    String(low),
    String(close),
    String(vol),
    resolvedCloseTimeMs,
    "0",
    100,
    "0",
    "0",
    "0",
  ];
}

function addDays(isoDate: string, delta: number): string {
  const d = new Date(`${isoDate}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

describe("crypto-rest provider", () => {
  it("exports 3.5s default single-source timeout constant", () => {
    expect(CRYPTO_REST_TIMEOUT_MS).toBe(3_500);
  });

  it("CR-01: fetches OKX BTC-USD quote and daily history with USDT labeling and incomplete bar exclusion", async () => {
    const fixedNow = new Date("2026-06-10T12:00:00.000Z");
    const cacheDir = await makeTempDir();
    const requestedUrls: string[] = [];

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("/api/v5/market/ticker?")) {
        return makeJsonResponse({
          code: "0",
          msg: "",
          data: [
            {
              instId: "BTC-USDT",
              last: "95000.5",
              open24h: "90000",
              ts: String(Date.parse("2026-06-10T11:59:00.000Z")),
            },
          ],
        });
      }
      if (url.includes("/api/v5/market/candles?")) {
        return makeJsonResponse({
          code: "0",
          msg: "",
          data: [
            makeOkxCandle("2026-06-10", 95100, "0"),
            makeOkxCandle("2026-06-09", 94000, "1"),
            // Intentionally skip 2026-06-08 to verify possibleGapDates
            makeOkxCandle("2026-06-07", 93000, "1"),
          ],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const quote = await fetchOkxQuote("BTC-USD", {
      fetchImpl: mockFetch as unknown as typeof fetch,
      skipRateLimit: true,
      now: () => fixedNow,
    });

    expect(quote.provider).toBe("okx");
    expect(quote.ticker).toBe("BTC-USD");
    expect(quote.upstreamSymbol).toBe("BTC-USDT");
    expect(quote.currency).toBe("USDT");
    expect(quote.price).toBeCloseTo(95000.5);
    expect(quote.changePercent).toBeCloseTo(((95000.5 - 90000) / 90000) * 100);
    expect(quote.marketSymbolKnown).toBe(true);
    expect(quote.marketTimeKnown).toBe(true);
    expect(quote.sourceUrl).toBe("https://www.okx.com/trade-spot/btc-usdt");
    expect(requestedUrls[0]).toContain("instId=BTC-USDT");

    const history = await fetchOkxPriceHistory("BTC-USD", {
      range: "1mo",
      interval: "1d",
      fetchImpl: mockFetch as unknown as typeof fetch,
      skipRateLimit: true,
      now: () => fixedNow,
      parquetCacheDir: cacheDir,
    });

    expect(history.provider).toBe("okx");
    expect(history.ticker).toBe("BTC-USD");
    expect(history.upstreamSymbol).toBe("BTC-USDT");
    expect(history.currency).toBe("USDT");
    expect(history.perYear).toBe(365);
    expect(history.exchangeTimezone).toBe("UTC");
    expect(history.instrumentType).toBe("CRYPTOCURRENCY");
    expect(history.priceBasis).toBe("provider_close");
    expect(history.cutoffClosed).toBe(false);
    expect(history.sourceUrl).toBe("https://www.okx.com/trade-spot/btc-usdt");

    expect(history.dates).toEqual(["2026-06-07", "2026-06-09", "2026-06-10"]);
    expect(history.closes).toEqual([93000, 94000, 95100]);
    expect(history.status).toEqual(["final", "provisional", "incomplete"]);

    expect(history.adjusted?.dates).toEqual(["2026-06-07", "2026-06-09"]);
    expect(history.adjusted?.closes).toEqual([93000, 94000]);
    expect(history.adjusted?.status).toEqual(["final", "provisional"]);
    expect(history.adjusted?.coverage.excludedDates).toEqual(["2026-06-10"]);
    expect(history.adjusted?.coverage.possibleGapDates).toEqual(["2026-06-08"]);

    // Verify Parquet file isolated under <cacheDir>/okx/BTC-USD.parquet
    const okxParquetPath = path.join(cacheDir, "okx", "BTC-USD.parquet");
    expect((await stat(okxParquetPath)).isFile()).toBe(true);

    // Subsequent fetch hits Parquet cache and preserves incomplete bar exclusion & cutoffClosed=false
    const callCountBeforeCacheHit = mockFetch.mock.calls.length;
    const cached = await fetchOkxPriceHistory("BTC-USD", {
      range: "5d",
      interval: "1d",
      fetchImpl: mockFetch as unknown as typeof fetch,
      skipRateLimit: true,
      now: () => fixedNow,
      parquetCacheDir: cacheDir,
    });
    expect(mockFetch.mock.calls.length).toBe(callCountBeforeCacheHit);
    expect(cached.provider).toBe("okx");
    expect(cached.currency).toBe("USDT");
    expect(cached.cutoffClosed).toBe(false);
    expect(cached.status).toEqual(["final", "provisional", "incomplete"]);
    expect(cached.adjusted?.coverage.excludedDates).toEqual(["2026-06-10"]);
  });

  it("CR-02: switches to OKX history-candles for >300 bars, paginates by after, deduplicates and sorts ascending", async () => {
    const fixedNow = new Date("2026-06-10T12:00:00.000Z");
    const calls: string[] = [];

    // 300 bars in candles: 2026-06-10 back to 2025-08-15
    const page0 = Array.from({ length: 300 }, (_, idx) => {
      const date = addDays("2026-06-10", -idx);
      return makeOkxCandle(date, 90000 - idx, idx === 0 ? "0" : "1");
    });
    const oldest0 = addDays("2026-06-10", -299); // 2025-08-15

    // 100 bars in history-candles page 1 (overlapping oldest0 to test dedup): 2025-08-15 back to 2025-05-08
    const page1 = Array.from({ length: 100 }, (_, idx) => {
      const date = addDays(oldest0, -idx);
      return makeOkxCandle(date, 80000 - idx, "1");
    });
    const oldest1 = addDays(oldest0, -99); // 2025-05-08

    // Final page covering beyond 2024-06-10 (range = 2y)
    const page2 = [
      makeOkxCandle(addDays(oldest1, -1), 70000, "1"),
      makeOkxCandle("2024-06-10", 65000, "1"),
      makeOkxCandle("2024-06-09", 64000, "1"),
    ];

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/api/v5/market/candles?")) {
        return makeJsonResponse({ code: "0", data: page0 });
      }
      if (url.includes("/api/v5/market/history-candles?")) {
        const after = new URL(url).searchParams.get("after");
        if (after === String(Date.parse(`${oldest0}T00:00:00.000Z`))) {
          return makeJsonResponse({ code: "0", data: page1 });
        }
        if (after === String(Date.parse(`${oldest1}T00:00:00.000Z`))) {
          return makeJsonResponse({ code: "0", data: page2 });
        }
        return makeJsonResponse({ code: "0", data: [] });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const history = await fetchOkxPriceHistory("BTC-USDT", {
      range: "2y",
      interval: "1d",
      fetchImpl: mockFetch as unknown as typeof fetch,
      skipRateLimit: true,
      now: () => fixedNow,
    });

    expect(calls).toHaveLength(3);
    expect(calls[0]).toContain("/candles?");
    expect(calls[1]).toContain("/history-candles?");
    expect(calls[2]).toContain("/history-candles?");
    expect(history.ticker).toBe("BTC-USDT");
    expect(history.upstreamSymbol).toBe("BTC-USDT");
    expect(history.currency).toBe("USDT");
    // Out-of-range 2024-06-09 excluded; 2024-06-10 included
    expect(history.dates[0]).toBe("2024-06-10");
    expect(history.dates.at(-1)).toBe("2026-06-10");
    // Strictly ascending & deduplicated
    for (let i = 1; i < history.dates.length; i += 1) {
      expect((history.dates[i] ?? "") > (history.dates[i - 1] ?? "")).toBe(true);
    }
    expect(history.status?.at(-1)).toBe("incomplete");
    expect(history.cutoffClosed).toBe(false);
    expect(history.adjusted?.coverage.excludedDates).toEqual(["2026-06-10"]);
  });

  it("CR-03: fetches Binance BTC-USD quote and daily/weekly history with USDT labeling, incomplete bar exclusion, and provider-isolated cache", async () => {
    const fixedNow = new Date("2026-06-10T12:00:00.000Z");
    const nowMs = fixedNow.getTime();
    const cacheDir = await makeTempDir();
    const urls: string[] = [];

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("/api/v3/ticker/24hr?")) {
        return makeJsonResponse({
          symbol: "BTCUSDT",
          lastPrice: "95200.25",
          priceChangePercent: "3.14",
          closeTime: nowMs - 1000,
        });
      }
      if (url.includes("/api/v3/klines?")) {
        const interval = new URL(url).searchParams.get("interval");
        if (interval === "1d") {
          return makeJsonResponse([
            makeBinanceKline("2026-06-08", 93000),
            makeBinanceKline("2026-06-09", 94000),
            // Future closeTime -> incomplete
            makeBinanceKline("2026-06-10", 95200, nowMs + 3_600_000),
          ]);
        }
        if (interval === "1w") {
          return makeJsonResponse([
            makeBinanceKline("2026-05-25", 90000),
            makeBinanceKline("2026-06-01", 92500),
            makeBinanceKline("2026-06-08", 95200, Date.parse("2026-06-14T23:59:59.999Z")),
          ]);
        }
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const quote = await fetchBinanceQuote("BTC-USD", {
      fetchImpl: mockFetch as unknown as typeof fetch,
      skipRateLimit: true,
      now: () => fixedNow,
    });

    expect(quote.provider).toBe("binance");
    expect(quote.ticker).toBe("BTC-USD");
    expect(quote.upstreamSymbol).toBe("BTCUSDT");
    expect(quote.currency).toBe("USDT");
    expect(quote.price).toBeCloseTo(95200.25);
    expect(quote.changePercent).toBeCloseTo(3.14);
    expect(quote.marketSymbolKnown).toBe(true);
    expect(quote.marketTimeKnown).toBe(true);
    expect(quote.sourceUrl).toBe("https://www.binance.com/en/trade/BTC_USDT");
    expect(urls[0]).toContain("symbol=BTCUSDT");

    const daily = await fetchBinancePriceHistory("BTC-USD", {
      range: "1mo",
      interval: "1d",
      fetchImpl: mockFetch as unknown as typeof fetch,
      skipRateLimit: true,
      now: () => fixedNow,
      parquetCacheDir: cacheDir,
    });

    expect(daily.provider).toBe("binance");
    expect(daily.ticker).toBe("BTC-USD");
    expect(daily.upstreamSymbol).toBe("BTCUSDT");
    expect(daily.currency).toBe("USDT");
    expect(daily.perYear).toBe(365);
    expect(daily.cutoffClosed).toBe(false);
    expect(daily.sourceUrl).toBe("https://www.binance.com/en/trade/BTC_USDT");
    expect(daily.status).toEqual(["final", "provisional", "incomplete"]);
    expect(daily.adjusted?.dates).toEqual(["2026-06-08", "2026-06-09"]);
    expect(daily.adjusted?.coverage.excludedDates).toEqual(["2026-06-10"]);

    // Verify Parquet cache isolated under binance/ and invisible to okx store
    expect((await stat(path.join(cacheDir, "binance", "BTC-USD.parquet"))).isFile()).toBe(true);
    const okxStore = new ParquetPriceStore({ provider: "okx", cacheDir });
    expect(await okxStore.readPriceHistory("BTC-USD", "5d", fixedNow)).toBeNull();
    const binanceStore = new ParquetPriceStore({ provider: "binance", cacheDir });
    const binanceCached = await binanceStore.readPriceHistory("BTC-USD", "5d", fixedNow);
    expect(binanceCached?.metadata.provider).toBe("binance");
    expect(binanceCached?.metadata.currency).toBe("USDT");
    expect(binanceCached?.metadata.cutoffClosed).toBe(false);

    // Weekly interval
    const weekly = await fetchBinancePriceHistory("BTC-USD", {
      range: "1mo",
      interval: "1wk",
      fetchImpl: mockFetch as unknown as typeof fetch,
      skipRateLimit: true,
      now: () => fixedNow,
    });
    expect(weekly.interval).toBe("1wk");
    expect(weekly.perYear).toBe(52);
    expect(weekly.status).toEqual(["final", "provisional", "incomplete"]);
    expect(weekly.adjusted?.dates).toEqual(["2026-05-25", "2026-06-01"]);
  });

  it("paginates Binance klines when page hits 1000-bar limit", async () => {
    const startDate = "2023-01-01";
    const fixedNow = new Date("2026-01-10T12:00:00.000Z");
    const page1 = Array.from({ length: 1000 }, (_, idx) =>
      makeBinanceKline(addDays(startDate, idx), 30000 + idx),
    );
    const page2Start = addDays(startDate, 1000);
    const page2 = [
      makeBinanceKline(page2Start, 41000),
      makeBinanceKline(addDays(page2Start, 1), 41500),
    ];

    let callIndex = 0;
    const mockFetch = vi.fn(async () => {
      callIndex += 1;
      return makeJsonResponse(callIndex === 1 ? page1 : page2);
    });

    const history = await fetchBinancePriceHistory("ETH-USD", {
      range: "5y",
      interval: "1d",
      fetchImpl: mockFetch as unknown as typeof fetch,
      skipRateLimit: true,
      now: () => fixedNow,
    });

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(history.upstreamSymbol).toBe("ETHUSDT");
    expect(history.dates).toHaveLength(1002);
    expect(history.dates[0]).toBe(startDate);
    expect(history.dates.at(-1)).toBe(addDays(page2Start, 1));
    expect(history.cutoffClosed).toBe(true);
  });

  it("honors timeoutMs and external AbortSignal early cancellation", async () => {
    const hangingFetch = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason ?? new DOMException("Aborted", "AbortError"));
          });
        }),
    );

    const startTimeout = Date.now();
    await expect(
      fetchOkxQuote("BTC-USD", {
        timeoutMs: 60,
        fetchImpl: hangingFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);
    expect(Date.now() - startTimeout).toBeLessThan(300);

    const controller = new AbortController();
    setTimeout(() => controller.abort(), 30);
    const startAbort = Date.now();
    await expect(
      fetchBinancePriceHistory("BTC-USD", {
        signal: controller.signal,
        timeoutMs: 3_500,
        fetchImpl: hangingFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);
    expect(Date.now() - startAbort).toBeLessThan(300);
  });

  it("normalizes OKX/Binance API error codes, invalid payloads, non-crypto symbols, and unsupported intervals", async () => {
    // Non-crypto symbols
    await expect(fetchOkxQuote("AAPL", { skipRateLimit: true })).rejects.toThrow(DataSourceError);
    await expect(fetchBinanceQuote("600519.SH", { skipRateLimit: true })).rejects.toThrow(
      DataSourceError,
    );

    // Unsupported intervals
    await expect(
      fetchOkxPriceHistory("BTC-USD", { interval: "5d", skipRateLimit: true }),
    ).rejects.toThrow(DataSourceError);
    await expect(
      fetchBinancePriceHistory("BTC-USD", { interval: "3mo", skipRateLimit: true }),
    ).rejects.toThrow(DataSourceError);

    // OKX non-zero business error code
    const okxErrFetch = vi.fn(async () =>
      makeJsonResponse({ code: "51001", msg: "Instrument ID does not exist", data: [] }),
    );
    await expect(
      fetchOkxQuote("BTC-USD", {
        fetchImpl: okxErrFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(/51001/);

    // OKX empty data array & invalid last price
    const okxEmptyFetch = vi.fn(async () => makeJsonResponse({ code: "0", data: [] }));
    await expect(
      fetchOkxQuote("BTC-USD", {
        fetchImpl: okxEmptyFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);

    const okxBadPriceFetch = vi.fn(async () =>
      makeJsonResponse({ code: "0", data: [{ instId: "BTC-USDT", last: "not-a-number" }] }),
    );
    await expect(
      fetchOkxQuote("BTC-USD", {
        fetchImpl: okxBadPriceFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);

    // OKX all invalid candles -> throws DataSourceError
    const okxInvalidCandlesFetch = vi.fn(async () =>
      makeJsonResponse({ code: "0", data: [["bad"], makeOkxCandle("2026-06-01", -1, "1")] }),
    );
    await expect(
      fetchOkxPriceHistory("BTC-USD", {
        range: "1mo",
        fetchImpl: okxInvalidCandlesFetch as unknown as typeof fetch,
        skipRateLimit: true,
        now: () => new Date("2026-06-10T00:00:00Z"),
      }),
    ).rejects.toThrow(DataSourceError);

    // Binance error code payload on quote & klines
    const binanceErrFetch = vi.fn(async () =>
      makeJsonResponse({ code: -1121, msg: "Invalid symbol." }),
    );
    await expect(
      fetchBinanceQuote("BTC-USD", {
        fetchImpl: binanceErrFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(/-1121/);
    await expect(
      fetchBinancePriceHistory("BTC-USD", {
        fetchImpl: binanceErrFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(/-1121/);

    // Binance unexpected array / non-array payload
    const binanceBadQuote = vi.fn(async () => makeJsonResponse([]));
    await expect(
      fetchBinanceQuote("BTC-USD", {
        fetchImpl: binanceBadQuote as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);

    const binanceBadKlines = vi.fn(async () => makeJsonResponse({ foo: "bar" }));
    await expect(
      fetchBinancePriceHistory("BTC-USD", {
        fetchImpl: binanceBadKlines as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);

    // HTTP 429 normalized to DataSourceError with status
    const http429Fetch = vi.fn(async () => new Response("Too Many Requests", { status: 429 }));
    await expect(
      fetchBinanceQuote("BTC-USD", {
        fetchImpl: http429Fetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toMatchObject({ name: "DataSourceError", status: 429 });
  });

  it("covers weekly/monthly intervals, optional quote fields, malformed rows, cache currency guard, and history-candles termination", async () => {
    const fixedNow = new Date("2026-06-10T12:00:00.000Z");
    const cacheDir = await makeTempDir();

    // OKX quote with missing open24h/ts and mismatched instId
    const okxMinimalQuote = vi.fn(async () =>
      makeJsonResponse({ code: "0", data: [{ instId: "OTHER-USDT", last: "100" }] }),
    );
    const okxQuoteRes = await fetchOkxQuote("BTC-USD", {
      fetchImpl: okxMinimalQuote as unknown as typeof fetch,
      minIntervalMs: 0,
      now: () => fixedNow,
    });
    expect(okxQuoteRes.changePercent).toBeNull();
    expect(okxQuoteRes.marketSymbolKnown).toBe(false);
    expect(okxQuoteRes.marketTimeKnown).toBe(false);
    expect(okxQuoteRes.asOf).toBe(fixedNow.toISOString());

    // OKX 1wk and 1mo intervals + malformed OHLC values (empty string / null)
    const okxIntervalFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      expect(url).toMatch(/bar=(1Wutc|1Mutc)/);
      const ts = String(Date.parse("2026-05-01T00:00:00.000Z"));
      return makeJsonResponse({
        code: "0",
        data: [[ts, "", null, "0", "90000", "10", "0", "0", "1"]],
      });
    });
    const okxWk = await fetchOkxPriceHistory("BTC-USD", {
      range: "3mo",
      interval: "1wk",
      fetchImpl: okxIntervalFetch as unknown as typeof fetch,
      skipRateLimit: true,
      now: () => fixedNow,
    });
    expect(okxWk.perYear).toBe(52);
    expect(okxWk.opens).toEqual([null]);
    expect(okxWk.highs).toEqual([null]);
    expect(okxWk.adjusted?.lows).toEqual([null]);

    const okxMo = await fetchOkxPriceHistory("BTC-USD", {
      range: "1y",
      interval: "1mo",
      fetchImpl: okxIntervalFetch as unknown as typeof fetch,
      skipRateLimit: true,
      now: () => fixedNow,
    });
    expect(okxMo.perYear).toBe(12);

    // OKX non-array data payload and non-string error code
    const okxNonArrayFetch = vi.fn(async () => makeJsonResponse({ code: "0", data: "oops" }));
    await expect(
      fetchOkxQuote("BTC-USD", {
        fetchImpl: okxNonArrayFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);

    const okxNumericCodeFetch = vi.fn(async () => makeJsonResponse({ code: 50001 }));
    await expect(
      fetchOkxQuote("BTC-USD", {
        fetchImpl: okxNumericCodeFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(/50001/);

    // OKX history-candles returning empty array stops paging cleanly
    const oldest = addDays("2026-06-10", -299);
    const okxEmptyPageFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/candles?")) {
        const page0 = Array.from({ length: 300 }, (_, idx) =>
          makeOkxCandle(addDays("2026-06-10", -idx), 90000 - idx, "1"),
        );
        return makeJsonResponse({ code: "0", data: page0 });
      }
      expect(url).toContain(`after=${Date.parse(`${oldest}T00:00:00.000Z`)}`);
      return makeJsonResponse({ code: "0", data: [] });
    });
    const okxPaged = await fetchOkxPriceHistory("BTC-USD", {
      range: "2y",
      interval: "1d",
      fetchImpl: okxEmptyPageFetch as unknown as typeof fetch,
      skipRateLimit: true,
      now: () => fixedNow,
    });
    expect(okxPaged.dates).toHaveLength(300);
    expect(okxPaged.cutoffClosed).toBe(true);

    // Binance quote invalid lastPrice & minimal fields
    const binanceBadPrice = vi.fn(async () =>
      makeJsonResponse({ symbol: "BTCUSDT", lastPrice: "-1" }),
    );
    await expect(
      fetchBinanceQuote("BTC-USD", {
        fetchImpl: binanceBadPrice as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);

    const binanceMinimalQuote = vi.fn(async () => makeJsonResponse({ lastPrice: "50000" }));
    const binanceMinRes = await fetchBinanceQuote("BTC-USD", {
      fetchImpl: binanceMinimalQuote as unknown as typeof fetch,
      minIntervalMs: 0,
      now: () => fixedNow,
    });
    expect(binanceMinRes.marketSymbolKnown).toBe(false);
    expect(binanceMinRes.marketTimeKnown).toBe(false);
    expect(binanceMinRes.changePercent).toBeNull();

    // Binance 1mo interval + skips malformed rows
    const binanceMoFetch = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toContain("interval=1M");
      return makeJsonResponse([["bad"], makeBinanceKline("2026-05-01", 88000)]);
    });
    const binanceMo = await fetchBinancePriceHistory("BTC-USD", {
      range: "1y",
      interval: "1mo",
      fetchImpl: binanceMoFetch as unknown as typeof fetch,
      skipRateLimit: true,
      now: () => fixedNow,
    });
    expect(binanceMo.perYear).toBe(12);
    expect(binanceMo.closes).toEqual([88000]);

    // Binance empty klines throws DataSourceError
    const binanceEmptyKlines = vi.fn(async () => makeJsonResponse([]));
    await expect(
      fetchBinancePriceHistory("BTC-USD", {
        fetchImpl: binanceEmptyKlines as unknown as typeof fetch,
        skipRateLimit: true,
        now: () => fixedNow,
      }),
    ).rejects.toThrow(DataSourceError);

    // Parquet cache entry with wrong currency ("USD") is ignored and refetched from OKX
    const okxStore = new ParquetPriceStore({ provider: "okx", cacheDir });
    await okxStore.upsertPriceHistory(
      "BTC-USD",
      [
        {
          date: "2026-06-09",
          open: 90000,
          high: 91000,
          low: 89000,
          close: 90500,
          adj_close: 90500,
          volume: 100,
        },
      ],
      {
        updatedAt: fixedNow,
        metadata: {
          provider: "okx",
          currency: "USD",
          ticker: "BTC-USD",
        },
      },
    );
    const refetchSpy = vi.fn(async () =>
      makeJsonResponse({ code: "0", data: [makeOkxCandle("2026-06-09", 94500, "1")] }),
    );
    const refetched = await fetchOkxPriceHistory("BTC-USD", {
      range: "5d",
      interval: "1d",
      parquetCacheDir: cacheDir,
      fetchImpl: refetchSpy as unknown as typeof fetch,
      skipRateLimit: true,
      now: () => fixedNow,
    });
    expect(refetchSpy).toHaveBeenCalledTimes(1);
    expect(refetched.currency).toBe("USDT");
    expect(refetched.closes).toEqual([94500]);

    // Custom rateLimiter + OKX non-advancing history-candles cursor + malformed row inside history-candles
    const customLimiter = new PerHostRateLimiter({ intervalsMs: { okx: 0, binance: 0 } });
    const stalledHistoryFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/candles?")) {
        const page0 = Array.from({ length: 300 }, (_, idx) =>
          makeOkxCandle(addDays("2026-06-10", -idx), 90000 - idx, "1"),
        );
        return makeJsonResponse({ code: "0", data: page0 });
      }
      // Return a malformed row + a bar whose timestamp is NOT earlier than cursor
      return makeJsonResponse({
        code: "0",
        data: [["bad"], makeOkxCandle("2026-06-05", 91000, "1")],
      });
    });
    const stalledRes = await fetchOkxPriceHistory("BTC-USD", {
      range: "max",
      interval: "1d",
      fetchImpl: stalledHistoryFetch as unknown as typeof fetch,
      rateLimiter: customLimiter,
      now: () => fixedNow,
    });
    expect(stalledHistoryFetch).toHaveBeenCalledTimes(2);
    expect(stalledRes.dates).toHaveLength(300);

    // OKX error with missing code/msg & Binance error with missing msg
    const okxNoCodeFetch = vi.fn(async () => makeJsonResponse({}));
    await expect(
      fetchOkxQuote("BTC-USD", {
        fetchImpl: okxNoCodeFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(/missing/);

    const binanceNoMsgFetch = vi.fn(async () => makeJsonResponse({ code: -1000 }));
    await expect(
      fetchBinanceQuote("BTC-USD", {
        fetchImpl: binanceNoMsgFetch as unknown as typeof fetch,
        rateLimiter: customLimiter,
      }),
    ).rejects.toThrow(/unknown error/);

    // Binance klines with default options when cache is corrupt/unreadable falls back cleanly
    const binanceCorruptDir = await makeTempDir();
    const binanceStore = new ParquetPriceStore({
      provider: "binance",
      cacheDir: binanceCorruptDir,
    });
    const binanceRes = await fetchBinancePriceHistory("BTC-USD", {
      range: "max",
      interval: "1d",
      parquetCacheDir: binanceCorruptDir,
      fetchImpl: vi.fn(async () =>
        makeJsonResponse([makeBinanceKline("2026-06-09", 93000)]),
      ) as unknown as typeof fetch,
      skipRateLimit: true,
      now: () => fixedNow,
    });
    expect(binanceRes.closes).toEqual([93000]);
    expect(
      (await binanceStore.readPriceHistory("BTC-USD", "max", fixedNow))?.metadata.maxCovered,
    ).toBe(true);
  });
});

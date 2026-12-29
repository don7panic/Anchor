import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DataSourceError } from "../src/mcp/providers/data-source-error.js";
import { ParquetPriceStore } from "../src/mcp/providers/parquet-price-store.js";
import { PerHostRateLimiter, resetRateLimiters } from "../src/mcp/providers/rate-limiter.js";
import {
  SINA_US_SOURCE,
  fetchSinaUsPriceHistory,
  nyLocalToUtcIso,
  parseSinaUsJsonp,
} from "../src/mcp/providers/sina-us.js";

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "anchor-sina-us-test-"));
  tempDirs.push(dir);
  return dir;
}

function makeSinaJsonp(
  bars: Array<{ d: string; o: string; h: string; l: string; c: string; v: string }>,
  withBanner = true,
): string {
  const banner = withBanner ? "/*<script>location.href='//sina.com';</script>*/\n" : "";
  return `${banner}var x=(${JSON.stringify(bars)});`;
}

function createMockFetch(body: string, status = 200) {
  return vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
    return new Response(body, { status });
  });
}

afterEach(async () => {
  resetRateLimiters();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("sina-us provider", () => {
  it("SN-US-01: parses JSONP, sends Referer + uses sina rate limiter, maps BRK-B -> BRK.B, slices range, and marks unadjusted", async () => {
    const body = makeSinaJsonp([
      { d: "2026-07-08", o: "420.00", h: "422.50", l: "419.10", c: "421.00", v: "3100000" },
      { d: "2026-07-13", o: "424.00", h: "426.00", l: "423.00", c: "425.25", v: "2900000" },
      { d: "2026-07-15", o: "428.00", h: "431.00", l: "427.50", c: "430.50", v: "3400000" },
      // Unsorted duplicate should overwrite earlier entry and sort ascending
      { d: "2026-07-14", o: "425.00", h: "427.50", l: "424.00", c: "426.00", v: "2500000" },
      { d: "2026-07-14", o: "425.50", h: "428.00", l: "424.50", c: "427.00", v: "2600000" },
      // Invalid rows should be skipped
      { d: "2026-02-30", o: "1", h: "1", l: "1", c: "1", v: "1" },
      { d: "2026-07-12", o: "422", h: "423", l: "421", c: "0", v: "100" },
    ]);
    const mockFetch = createMockFetch(body);
    const limiter = new PerHostRateLimiter({ intervalsMs: { sina: 0 } });
    const acquireSpy = vi.spyOn(limiter, "acquire");

    const result = await fetchSinaUsPriceHistory("BRK-B", {
      range: "5d",
      // 2026-07-15 16:10 EDT (post-close)
      now: () => new Date("2026-07-15T20:10:00.000Z"),
      fetchImpl: mockFetch as unknown as typeof fetch,
      rateLimiter: limiter,
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = mockFetch.mock.calls[0] ?? [];
    expect(String(calledUrl)).toBe(
      "https://stock.finance.sina.com.cn/usstock/api/jsonp_v2.php/var%20x=/US_MinKService.getDailyK?symbol=BRK.B",
    );
    expect(calledInit?.headers).toEqual({ Referer: "https://stock.finance.sina.com.cn/" });
    expect(acquireSpy).toHaveBeenCalledWith("sina", expect.any(AbortSignal), undefined);

    expect(result.provider).toBe("sina");
    expect(result.ticker).toBe("BRK-B");
    expect(result.upstreamSymbol).toBe("BRK.B");
    expect(result.currency).toBe("USD");
    expect(result.priceBasis).toBe("unadjusted");
    expect(result.volumeUnit).toBe("shares");
    expect(result.adjusted).toBeUndefined();
    expect("adjusted" in result).toBe(false);
    expect(result.interval).toBe("1d");
    expect(result.perYear).toBe(252);
    expect(result.exchangeTimezone).toBe("America/New_York");
    expect(result.marketTimeKnown).toBe(true);
    expect(result.marketSymbolKnown).toBe(true);
    expect(result.sourceUrl).toBe("https://stock.finance.sina.com.cn/usstock/quotes/BRK.B.html");

    // 5d range starting from 2026-07-10 excludes 2026-07-08
    expect(result.dates).toEqual(["2026-07-13", "2026-07-14", "2026-07-15"]);
    expect(result.closes).toEqual([425.25, 427, 430.5]);
    expect(result.opens).toEqual([424, 425.5, 428]);
    expect(result.highs).toEqual([426, 428, 431]);
    expect(result.lows).toEqual([423, 424.5, 427.5]);
    expect(result.volumes).toEqual([2900000, 2600000, 3400000]);
    expect(result.status).toEqual(["final", "final", "provisional"]);
    expect(result.cutoffClosed).toBe(true);
    expect(result.marketDate).toBe("2026-07-15");
    expect(result.excludedDates).toBeUndefined();
    // 16:00 EDT == 20:00:00.000Z
    expect(result.asOf).toBe("2026-07-15T20:00:00.000Z");
  });

  it("SN-US-01: supports explicit startDate/endDate slicing", async () => {
    const body = makeSinaJsonp([
      { d: "2026-07-10", o: "200", h: "202", l: "199", c: "201", v: "1000" },
      { d: "2026-07-13", o: "202", h: "204", l: "201", c: "203", v: "1100" },
      { d: "2026-07-14", o: "203", h: "206", l: "202", c: "205", v: "1200" },
      { d: "2026-07-15", o: "205", h: "207", l: "204", c: "206", v: "1300" },
    ]);
    const mockFetch = createMockFetch(body);

    const result = await fetchSinaUsPriceHistory("AAPL", {
      startDate: "2026-07-13",
      endDate: "2026-07-14",
      now: () => new Date("2026-07-15T21:00:00.000Z"),
      fetchImpl: mockFetch as unknown as typeof fetch,
      skipRateLimit: true,
    });

    expect(result.dates).toEqual(["2026-07-13", "2026-07-14"]);
    expect(result.closes).toEqual([203, 205]);
    expect(result.marketDate).toBe("2026-07-14");
    expect(result.asOf).toBe("2026-07-14T20:00:00.000Z");
  });

  it("SN-US-01: excludes intraday bar before 16:05 ET and handles EST/EDT DST and weekends", async () => {
    const summerBody = makeSinaJsonp([
      { d: "2026-07-14", o: "200", h: "203", l: "199", c: "202", v: "10000" },
      { d: "2026-07-15", o: "202", h: "206", l: "201", c: "205", v: "5000" },
      { d: "2026-07-16", o: "206", h: "207", l: "205", c: "206", v: "100" },
    ]);

    // 2026-07-15 16:04 EDT (1 minute before 16:05 ET close buffer)
    const intraday = await fetchSinaUsPriceHistory("AAPL", {
      range: "1mo",
      now: () => new Date("2026-07-15T20:04:00.000Z"),
      fetchImpl: createMockFetch(summerBody) as unknown as typeof fetch,
      skipRateLimit: true,
    });

    expect(intraday.dates).toEqual(["2026-07-14"]);
    expect(intraday.closes).toEqual([202]);
    expect(intraday.status).toEqual(["provisional"]);
    expect(intraday.cutoffClosed).toBe(false);
    expect(intraday.cutoffDate).toBe("2026-07-15");
    expect(intraday.excludedDates).toEqual(["2026-07-15", "2026-07-16"]);
    expect(intraday.marketDate).toBe("2026-07-14");
    expect(intraday.asOf).toBe("2026-07-14T20:00:00.000Z");

    // 2026-07-15 16:05 EDT (exact close buffer boundary)
    const atBoundary = await fetchSinaUsPriceHistory("AAPL", {
      range: "1mo",
      now: () => new Date("2026-07-15T20:05:00.000Z"),
      fetchImpl: createMockFetch(summerBody) as unknown as typeof fetch,
      skipRateLimit: true,
    });

    expect(atBoundary.dates).toEqual(["2026-07-14", "2026-07-15"]);
    expect(atBoundary.cutoffClosed).toBe(true);
    expect(atBoundary.asOf).toBe("2026-07-15T20:00:00.000Z");

    // Winter EST (UTC-5): 2026-01-15 16:10 EST == 21:10 UTC, close 16:00 EST == 21:00 UTC
    const winterBody = makeSinaJsonp([
      { d: "2026-01-14", o: "180", h: "182", l: "179", c: "181", v: "10000" },
      { d: "2026-01-15", o: "181", h: "184", l: "180", c: "183", v: "12000" },
    ]);
    const winter = await fetchSinaUsPriceHistory("AAPL", {
      range: "1mo",
      now: () => new Date("2026-01-15T21:10:00.000Z"),
      fetchImpl: createMockFetch(winterBody) as unknown as typeof fetch,
      skipRateLimit: true,
    });
    expect(winter.cutoffClosed).toBe(true);
    expect(winter.asOf).toBe("2026-01-15T21:00:00.000Z");

    // Weekend: Saturday 2026-07-18 10:00 EDT keeps Friday 2026-07-17 as closed
    const weekendBody = makeSinaJsonp([
      { d: "2026-07-16", o: "200", h: "202", l: "199", c: "201", v: "10000" },
      { d: "2026-07-17", o: "201", h: "204", l: "200", c: "203", v: "11000" },
    ]);
    const weekend = await fetchSinaUsPriceHistory("AAPL", {
      range: "1mo",
      now: () => new Date("2026-07-18T14:00:00.000Z"),
      fetchImpl: createMockFetch(weekendBody) as unknown as typeof fetch,
      skipRateLimit: true,
    });
    expect(weekend.dates).toEqual(["2026-07-16", "2026-07-17"]);
    expect(weekend.cutoffClosed).toBe(true);
    expect(weekend.cutoffDate).toBe("2026-07-17");
    expect(weekend.asOf).toBe("2026-07-17T20:00:00.000Z");
    expect(nyLocalToUtcIso("2026-01-15", 16, 0)).toBe("2026-01-15T21:00:00.000Z");
    expect(nyLocalToUtcIso("2026-07-15", 16, 0)).toBe("2026-07-15T20:00:00.000Z");
  });

  it("isolates Parquet cache under provider=sina, records cutoffClosed=false intraday, and refetches post-close", async () => {
    const cacheDir = await createTempDir();

    // Seed a Yahoo cache entry for AAPL — Sina must never read it
    const yahooStore = new ParquetPriceStore({ provider: "yahoo", cacheDir });
    await yahooStore.upsertPriceHistory(
      "AAPL",
      [
        {
          date: "2026-07-14",
          open: 100,
          high: 101,
          low: 99,
          close: 100,
          adj_close: 99,
          volume: 100,
        },
      ],
      {
        updatedAt: new Date("2026-07-15T18:00:00.000Z"),
        metadata: { currency: "USD", ticker: "AAPL", marketTimeKnown: true },
      },
    );

    const intradayBody = makeSinaJsonp([
      { d: "2026-07-13", o: "200", h: "201", l: "199", c: "200.5", v: "1000" },
      { d: "2026-07-14", o: "201", h: "203", l: "200", c: "202.5", v: "1200" },
      { d: "2026-07-15", o: "203", h: "206", l: "202", c: "205.5", v: "500" },
    ]);
    const fetch1 = createMockFetch(intradayBody);

    const first = await fetchSinaUsPriceHistory("AAPL", {
      range: "5d",
      now: () => new Date("2026-07-15T18:00:00.000Z"), // 14:00 EDT (intraday)
      parquetCacheDir: cacheDir,
      fetchImpl: fetch1 as unknown as typeof fetch,
      skipRateLimit: true,
    });
    expect(fetch1).toHaveBeenCalledTimes(1);
    expect(first.dates).toEqual(["2026-07-13", "2026-07-14"]);
    expect(first.cutoffClosed).toBe(false);

    // Verify isolated path and metadata in Parquet
    const sinaFile = path.join(cacheDir, "sina", "AAPL.parquet");
    expect((await stat(sinaFile)).isFile()).toBe(true);
    const sinaStore = new ParquetPriceStore({ provider: "sina", cacheDir });
    const stored = await sinaStore.readPriceHistory(
      "AAPL",
      "5d",
      new Date("2026-07-15T18:30:00.000Z"),
    );
    expect(stored?.metadata.provider).toBe("sina");
    expect(stored?.metadata.priceBasis).toBe("unadjusted");
    expect(stored?.metadata.volumeUnit).toBe("shares");
    expect(stored?.metadata.cutoffClosed).toBe(false);
    expect(stored?.rows.map((r) => r.date)).toEqual(["2026-07-13", "2026-07-14"]);
    expect(stored?.rows.every((r) => r.adj_close === null)).toBe(true);

    // Same intraday session hits cache without network call
    const fetch2 = createMockFetch(intradayBody);
    const cachedHit = await fetchSinaUsPriceHistory("AAPL", {
      range: "5d",
      now: () => new Date("2026-07-15T19:00:00.000Z"), // 15:00 EDT (still intraday)
      parquetCacheDir: cacheDir,
      fetchImpl: fetch2 as unknown as typeof fetch,
      skipRateLimit: true,
    });
    expect(fetch2).not.toHaveBeenCalled();
    expect(cachedHit.dates).toEqual(["2026-07-13", "2026-07-14"]);
    expect(cachedHit.cutoffClosed).toBe(false);
    expect(cachedHit.adjusted).toBeUndefined();

    // After 16:05 ET, stale intraday cache is bypassed and today's closed bar is fetched
    const fetch3 = createMockFetch(intradayBody);
    const postClose = await fetchSinaUsPriceHistory("AAPL", {
      range: "5d",
      now: () => new Date("2026-07-15T20:10:00.000Z"), // 16:10 EDT (closed)
      parquetCacheDir: cacheDir,
      fetchImpl: fetch3 as unknown as typeof fetch,
      skipRateLimit: true,
    });
    expect(fetch3).toHaveBeenCalledTimes(1);
    expect(postClose.dates).toEqual(["2026-07-13", "2026-07-14", "2026-07-15"]);
    expect(postClose.cutoffClosed).toBe(true);
  });

  it("SN-US-02: rejects non-daily intervals, non-US symbols, and invalid date overrides without network calls", async () => {
    const mockFetch = createMockFetch("var x=([]);");

    for (const interval of ["5d", "1wk", "1mo", "3mo"] as const) {
      await expect(
        fetchSinaUsPriceHistory("AAPL", {
          interval,
          fetchImpl: mockFetch as unknown as typeof fetch,
          skipRateLimit: true,
        }),
      ).rejects.toMatchObject({ name: "DataSourceError", source: SINA_US_SOURCE });
    }

    for (const symbol of ["0700.HK", "600519.SH", "BTC-USD", "^GSPC"]) {
      await expect(
        fetchSinaUsPriceHistory(symbol, {
          fetchImpl: mockFetch as unknown as typeof fetch,
          skipRateLimit: true,
        }),
      ).rejects.toThrow(DataSourceError);
    }

    await expect(
      fetchSinaUsPriceHistory("AAPL", {
        startDate: "2026-02-30",
        fetchImpl: mockFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);

    await expect(
      fetchSinaUsPriceHistory("AAPL", {
        startDate: "2026-07-20",
        endDate: "2026-07-10",
        fetchImpl: mockFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);

    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("SN-US-02: throws DataSourceError on malformed JSONP, empty payloads, or when only intraday bar exists", async () => {
    for (const malformed of [
      "",
      "<html>403 Forbidden</html>",
      "var x=(not-json);",
      'var x=({"d":"2026-07-15"});',
      "var x=([123]);",
      "var x=(42);",
    ]) {
      expect(() => parseSinaUsJsonp(malformed, "AAPL")).toThrow(DataSourceError);
      await expect(
        fetchSinaUsPriceHistory("AAPL", {
          fetchImpl: createMockFetch(malformed) as unknown as typeof fetch,
          skipRateLimit: true,
        }),
      ).rejects.toThrow(DataSourceError);
    }

    for (const empty of ["var x=([]);", "var x=(null);", "var x=[];"]) {
      expect(parseSinaUsJsonp(empty, "AAPL")).toEqual([]);
      await expect(
        fetchSinaUsPriceHistory("AAPL", {
          fetchImpl: createMockFetch(empty) as unknown as typeof fetch,
          skipRateLimit: true,
        }),
      ).rejects.toThrow(DataSourceError);
    }

    // Only an unclosed intraday bar exists -> rejected cleanly
    const onlyIntraday = makeSinaJsonp([
      { d: "2026-07-15", o: "200", h: "201", l: "199", c: "200.5", v: "100" },
    ]);
    await expect(
      fetchSinaUsPriceHistory("AAPL", {
        now: () => new Date("2026-07-15T18:00:00.000Z"),
        fetchImpl: createMockFetch(onlyIntraday) as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);
  });

  it("parses JSONP without leading banner and handles invalid NY conversion dates", () => {
    const parsed = parseSinaUsJsonp(
      makeSinaJsonp([{ d: "2026-07-14", o: "10", h: "12", l: "9", c: "11", v: "50" }], false),
    );
    expect(parsed).toEqual([
      { date: "2026-07-14", open: 10, high: 12, low: 9, close: 11, volume: 50 },
    ]);
    expect(() => nyLocalToUtcIso("bad-date", 16, 0)).toThrow(DataSourceError);
  });
});

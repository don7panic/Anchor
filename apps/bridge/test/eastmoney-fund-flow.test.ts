import { describe, expect, it, vi } from "vitest";
import { DataSourceError } from "../src/mcp/providers/data-source-error.js";
import {
  EASTMONEY_FUND_FLOW_DAILY_URL,
  EASTMONEY_FUND_FLOW_MIN_URL,
  fetchEastmoneyFundFlow,
} from "../src/mcp/providers/eastmoney-fund-flow.js";
import { PerHostRateLimiter } from "../src/mcp/providers/rate-limiter.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function textResponse(body: string, contentType = "text/html; charset=utf-8", status = 200) {
  return new Response(body, {
    status,
    headers: { "content-type": contentType },
  });
}

function createNoDelayLimiter(): PerHostRateLimiter {
  return new PerHostRateLimiter({
    intervalsMs: { eastmoney: 0, sina: 0, tencent: 0, okx: 0, binance: 0 },
  });
}

describe("eastmoney-fund-flow", () => {
  it("FF-01: parses A-share daily 5-tier fund flow and summary for 600519.SH", async () => {
    const requestedUrls: string[] = [];
    let requestedReferer: string | null = null;
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      requestedUrls.push(String(input));
      const headers = new Headers(init?.headers);
      requestedReferer = headers.get("referer");
      return jsonResponse({
        rc: 0,
        data: {
          code: "600519",
          market: 1,
          name: "贵州茅台",
          klines: [
            "2025-01-03,300,-100,-200,200,100,3.0,-1.0,-2.0,2.0,1.0,1530.5,1.2,0,0",
            "2025-01-02,-100,40,60,-60,-40,-1.0,0.4,0.6,-0.6,-0.4,1512.0,-0.5,0,0",
          ],
        },
      });
    });

    const result = await fetchEastmoneyFundFlow({
      ticker: "600519.SH",
      period: "daily",
      days: 30,
      fetchImpl,
      rateLimiter: createNoDelayLimiter(),
      now: () => "2025-01-04T00:00:00.000Z",
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const parsedUrl = new URL(requestedUrls[0] ?? "");
    expect(`${parsedUrl.origin}${parsedUrl.pathname}`).toBe(EASTMONEY_FUND_FLOW_DAILY_URL);
    expect(parsedUrl.searchParams.get("secid")).toBe("1.600519");
    expect(parsedUrl.searchParams.get("klt")).toBe("101");
    expect(parsedUrl.searchParams.get("lmt")).toBe("30");
    expect(requestedReferer).toBe("https://data.eastmoney.com/");

    expect(result.provider).toBe("eastmoney");
    expect(result.ticker).toBe("600519.SS");
    expect(result.secid).toBe("1.600519");
    expect(result.name).toBe("贵州茅台");
    expect(result.currency).toBe("CNY");
    expect(result.period).toBe("daily");
    expect(result.days).toBe(30);
    expect(result.asOf).toBe("2025-01-04T00:00:00.000Z");
    expect(result.sourceUrl).toBe("https://data.eastmoney.com/zjlx/600519.html");

    // Sorted ascending by date
    expect(result.rows.map((p) => p.time)).toEqual(["2025-01-02", "2025-01-03"]);
    expect(result.rows[1]).toEqual({
      time: "2025-01-03",
      mainNetInflow: 300,
      smallNetInflow: -100,
      mediumNetInflow: -200,
      largeNetInflow: 200,
      superLargeNetInflow: 100,
      mainNetInflowPct: 3,
      smallNetInflowPct: -1,
      mediumNetInflowPct: -2,
      largeNetInflowPct: 2,
      superLargeNetInflowPct: 1,
      close: 1530.5,
      changePct: 1.2,
    });

    expect(result.summary).toEqual({
      pointCount: 2,
      totalMainNetInflow: 200,
      totalSmallNetInflow: -60,
      totalMediumNetInflow: -140,
      totalLargeNetInflow: 140,
      totalSuperLargeNetInflow: 60,
      latestMainNetInflow: 300,
      latestTime: "2025-01-03",
      averageMainNetInflow: 100,
      positiveMainDays: 1,
      negativeMainDays: 1,
    });

    expect(result.coverage).toEqual({
      source: "eastmoney:fund_flow",
      requestedDays: 30,
      returnedPoints: 2,
      droppedMalformedRows: 0,
      empty: false,
      gapReason: null,
    });
  });

  it("FF-01: parses minute granularity via push2 endpoint and routes through eastmoney limiter", async () => {
    const requestedUrls: string[] = [];
    const timestamps: number[] = [];
    const limiter = new PerHostRateLimiter({ intervalsMs: { eastmoney: 40 } });

    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      requestedUrls.push(String(input));
      timestamps.push(Date.now());
      return jsonResponse({
        rc: 0,
        data: {
          name: "贵州茅台",
          klines: ["2025-01-03 09:31,120,-30,-90,70,50", "2025-01-03 09:32,200,-50,-150,120,80"],
        },
      });
    });

    const [first, second] = await Promise.all([
      fetchEastmoneyFundFlow({
        ticker: "600519.SH",
        period: "min",
        days: 1,
        fetchImpl,
        rateLimiter: limiter,
      }),
      fetchEastmoneyFundFlow({
        ticker: "000001.SZ",
        period: "min",
        days: 1,
        fetchImpl,
        rateLimiter: limiter,
      }),
    ]);

    expect(requestedUrls).toHaveLength(2);
    const url1 = new URL(requestedUrls[0] ?? "");
    const url2 = new URL(requestedUrls[1] ?? "");
    expect(`${url1.origin}${url1.pathname}`).toBe(EASTMONEY_FUND_FLOW_MIN_URL);
    expect(url1.searchParams.get("klt")).toBe("1");
    expect(url1.searchParams.get("lmt")).toBe("1");
    expect(url1.searchParams.get("secid")).toBe("1.600519");
    expect(url2.searchParams.get("secid")).toBe("0.000001");

    // Serialized by eastmoney per-host limiter
    expect((timestamps[1] ?? 0) - (timestamps[0] ?? 0)).toBeGreaterThanOrEqual(30);

    expect(first.period).toBe("min");
    expect(first.rows[0]).toEqual({
      time: "2025-01-03 09:31",
      mainNetInflow: 120,
      smallNetInflow: -30,
      mediumNetInflow: -90,
      largeNetInflow: 70,
      superLargeNetInflow: 50,
      mainNetInflowPct: null,
      smallNetInflowPct: null,
      mediumNetInflowPct: null,
      largeNetInflowPct: null,
      superLargeNetInflowPct: null,
      close: null,
      changePct: null,
    });
    expect(first.summary.totalMainNetInflow).toBe(320);
    expect(first.summary.latestMainNetInflow).toBe(200);
    expect(second.ticker).toBe("000001.SZ");
    expect(second.secid).toBe("0.000001");
  });

  it("FF-01: truncates minute granularity rows to the latest 120 entries", async () => {
    const klines: string[] = [];
    for (let i = 0; i < 150; i += 1) {
      const hour = 9 + Math.floor((30 + i) / 60);
      const minute = (30 + i) % 60;
      const time = `2025-01-03 ${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
      klines.push(`${time},${i + 1},0,0,0,0`);
    }

    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        rc: 0,
        data: { name: "贵州茅台", klines },
      }),
    );

    const result = await fetchEastmoneyFundFlow({
      ticker: "600519.SH",
      period: "min",
      days: 1,
      fetchImpl,
      rateLimiter: createNoDelayLimiter(),
    });

    expect(result.period).toBe("min");
    expect(result.rows).toHaveLength(120);
    expect(result.rows[0]?.time).toBe("2025-01-03 10:00");
    expect(result.rows[0]?.mainNetInflow).toBe(31);
    expect(result.rows[119]?.time).toBe("2025-01-03 11:59");
    expect(result.rows[119]?.mainNetInflow).toBe(150);
    expect(result.summary.pointCount).toBe(120);
    expect(result.summary.latestMainNetInflow).toBe(150);
    expect(result.coverage.returnedPoints).toBe(120);
  });

  it("FF-01: validates days boundaries (1..120), deduplicates, and slices daily output to days", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        rc: 0,
        data: {
          klines: [
            "2025-01-01,10,0,0,5,5",
            "2025-01-02,20,0,0,10,10",
            "2025-01-02,25,0,0,12,13",
            "2025-01-03,30,0,0,15,15",
          ],
        },
      }),
    );

    const sliced = await fetchEastmoneyFundFlow({
      ticker: "830799.BJ",
      days: 2,
      fetchImpl,
      rateLimiter: createNoDelayLimiter(),
    });
    expect(sliced.ticker).toBe("830799.BJ");
    expect(sliced.secid).toBe("0.830799");
    expect(sliced.currency).toBe("CNY");
    expect(sliced.rows.map((p) => p.time)).toEqual(["2025-01-02", "2025-01-03"]);
    expect(sliced.rows[0]?.mainNetInflow).toBe(25);
    expect(sliced.summary.totalMainNetInflow).toBe(55);

    const maxDays = await fetchEastmoneyFundFlow({
      ticker: "600519.SH",
      days: 120,
      fetchImpl,
      rateLimiter: createNoDelayLimiter(),
    });
    expect(maxDays.days).toBe(120);

    for (const badDays of [0, -1, 121, 1.5, Number.NaN]) {
      await expect(
        fetchEastmoneyFundFlow({
          ticker: "600519.SH",
          days: badDays,
          fetchImpl,
          rateLimiter: createNoDelayLimiter(),
        }),
      ).rejects.toThrow(DataSourceError);
    }

    await expect(
      fetchEastmoneyFundFlow({
        ticker: "600519.SH",
        // @ts-expect-error testing invalid runtime period
        period: "weekly",
        fetchImpl,
        rateLimiter: createNoDelayLimiter(),
      }),
    ).rejects.toThrow(DataSourceError);
  });

  it("FF-02: distinguishes empty klines/data from risk-control HTML and non-zero rc errors", async () => {
    const limiter = createNoDelayLimiter();

    const emptyKlinesFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        rc: 0,
        data: { name: "贵州茅台", klines: [] },
      }),
    );
    const emptyResult = await fetchEastmoneyFundFlow({
      ticker: "600519.SH",
      fetchImpl: emptyKlinesFetch,
      rateLimiter: limiter,
    });
    expect(emptyResult.rows).toEqual([]);
    expect(emptyResult.summary.pointCount).toBe(0);
    expect(emptyResult.summary.latestMainNetInflow).toBeNull();
    expect(emptyResult.summary.averageMainNetInflow).toBeNull();
    expect(emptyResult.coverage.empty).toBe(true);
    expect(emptyResult.coverage.gapReason).toBe("empty_klines");

    const nullDataFetch = vi.fn<typeof fetch>(async () => jsonResponse({ rc: 0, data: null }));
    const nullDataResult = await fetchEastmoneyFundFlow({
      ticker: "600519.SH",
      fetchImpl: nullDataFetch,
      rateLimiter: limiter,
    });
    expect(nullDataResult.rows).toEqual([]);
    expect(nullDataResult.coverage.empty).toBe(true);
    expect(nullDataResult.coverage.gapReason).toBe("empty_klines");

    // Non-zero rc error codes
    for (const rc of [100, 102, -1]) {
      const errorFetch = vi.fn<typeof fetch>(async () => jsonResponse({ rc, data: null }));
      await expect(
        fetchEastmoneyFundFlow({
          ticker: "600519.SH",
          fetchImpl: errorFetch,
          rateLimiter: limiter,
        }),
      ).rejects.toThrow(new RegExp(`rc=${rc}`));
    }

    // HTML / anti-bot response
    const htmlFetch = vi.fn<typeof fetch>(async () =>
      textResponse("<!DOCTYPE html><html><body>Access Denied</body></html>"),
    );
    await expect(
      fetchEastmoneyFundFlow({
        ticker: "600519.SH",
        fetchImpl: htmlFetch,
        rateLimiter: limiter,
      }),
    ).rejects.toThrow(/HTML\/anti-bot/);

    // Empty body / invalid JSON / missing rc / malformed structures
    const invalidBodies: Array<() => Response> = [
      () => textResponse("", "text/plain"),
      () => textResponse("not-json-at-all", "text/plain"),
      () => jsonResponse([]),
      () => jsonResponse({ data: { klines: [] } }),
      () => jsonResponse({ rc: 0, data: "bad" }),
      () => jsonResponse({ rc: 0, data: { klines: "bad" } }),
      () => textResponse("Forbidden", "text/plain", 403),
    ];

    for (const makeResponse of invalidBodies) {
      await expect(
        fetchEastmoneyFundFlow({
          ticker: "600519.SH",
          fetchImpl: vi.fn<typeof fetch>(async () => makeResponse()),
          rateLimiter: limiter,
        }),
      ).rejects.toThrow(DataSourceError);
    }
  });

  it("FF-02: drops malformed and non-finite rows and nulls non-finite optional columns", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        rc: 0,
        data: {
          name: "贵州茅台",
          klines: [
            12345,
            "2025-01-01,100,200",
            "2025-02-30,100,20,30,40,10",
            "2025-01-02,NaN,20,30,40,10",
            "2025-01-02,100,Infinity,30,40,10",
            "2025-01-02,100,20,-,40,10",
            "2025-01-03,500,-100,-200,150,50,NaN,Infinity,-,1.5,bad,1500.0,0.8",
          ],
        },
      }),
    );

    const result = await fetchEastmoneyFundFlow({
      ticker: "600519.SH",
      fetchImpl,
      rateLimiter: createNoDelayLimiter(),
    });

    expect(result.rows).toHaveLength(1);
    expect(result.coverage.droppedMalformedRows).toBe(6);
    expect(result.coverage.empty).toBe(false);
    expect(result.coverage.gapReason).toBeNull();
    expect(result.rows[0]).toEqual({
      time: "2025-01-03",
      mainNetInflow: 500,
      smallNetInflow: -100,
      mediumNetInflow: -200,
      largeNetInflow: 150,
      superLargeNetInflow: 50,
      mainNetInflowPct: null,
      smallNetInflowPct: null,
      mediumNetInflowPct: null,
      largeNetInflowPct: 1.5,
      superLargeNetInflowPct: null,
      close: 1500,
      changePct: 0.8,
    });

    // All rows malformed => empty with gapReason="all_rows_malformed"
    const allBadFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        rc: 0,
        data: { klines: ["bad", "2025-01-01,NaN,1,2,3,4"] },
      }),
    );
    const allBad = await fetchEastmoneyFundFlow({
      ticker: "600519.SH",
      fetchImpl: allBadFetch,
      rateLimiter: createNoDelayLimiter(),
    });
    expect(allBad.rows).toEqual([]);
    expect(allBad.coverage.droppedMalformedRows).toBe(2);
    expect(allBad.coverage.empty).toBe(true);
    expect(allBad.coverage.gapReason).toBe("all_rows_malformed");
  });

  it("FF-03: supports HK equity 0700.HK (116.00700) and rejects unsupported markets without fetching", async () => {
    const requestedUrls: string[] = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      requestedUrls.push(String(input));
      return jsonResponse({
        rc: 0,
        data: {
          name: "腾讯控股",
          klines: ["2025-01-02,1000,-200,-300,300,200,2.5,-0.5,-0.75,0.75,0.5,410.2,1.1"],
        },
      });
    });

    const hkResult = await fetchEastmoneyFundFlow({
      ticker: "0700.HK",
      days: 10,
      fetchImpl,
      rateLimiter: createNoDelayLimiter(),
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const url = new URL(requestedUrls[0] ?? "");
    expect(url.searchParams.get("secid")).toBe("116.00700");
    expect(hkResult.ticker).toBe("0700.HK");
    expect(hkResult.secid).toBe("116.00700");
    expect(hkResult.currency).toBe("HKD");
    expect(hkResult.sourceUrl).toBe("https://quote.eastmoney.com/hk/00700.html");
    expect(hkResult.rows).toHaveLength(1);
    expect(hkResult.summary.latestMainNetInflow).toBe(1000);

    // Unsupported markets rejected with zero HTTP calls
    fetchImpl.mockClear();
    for (const unsupported of ["AAPL", "BRK-B", "BTC-USD", "BTC-USDT", "^GSPC", "GC=F"]) {
      await expect(
        fetchEastmoneyFundFlow({
          ticker: unsupported,
          fetchImpl,
          rateLimiter: createNoDelayLimiter(),
        }),
      ).rejects.toThrow(DataSourceError);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

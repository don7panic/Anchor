import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EASTMONEY_SEARCH_SOURCE_URL,
  fetchEastmoneyPriceHistory,
  fetchEastmoneyQuote,
  fetchTencentPriceHistory,
  fetchTencentQuote,
  resolveExchangeCutoffState,
  searchEastmoneySymbols,
} from "../src/mcp/providers/cn-hk-providers.js";
import { DataSourceError } from "../src/mcp/providers/data-source-error.js";
import { ParquetPriceStore } from "../src/mcp/providers/parquet-price-store.js";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function bytesResponse(bytes: Uint8Array, status = 200): Response {
  return new Response(Buffer.from(bytes), {
    status,
    headers: { "content-type": "text/plain; charset=gb18030" },
  });
}

function buildTencentQuoteBytes(prefix: string, nameBytes: number[], rest: string): Uint8Array {
  return Buffer.concat([
    Buffer.from(prefix, "ascii"),
    Buffer.from(nameBytes),
    Buffer.from(rest, "ascii"),
  ]);
}

function buildTencentQuoteFields(overrides: Record<number, string>): string {
  const arr = Array.from({ length: 50 }, () => "");
  for (const [idx, val] of Object.entries(overrides)) {
    arr[Number(idx)] = val;
  }
  return arr.join("~");
}

function generateDailyRows(
  startIso: string,
  count: number,
  baseClose: number,
  volume: number,
): string[][] {
  const rows: string[][] = [];
  const d = new Date(`${startIso}T00:00:00.000Z`);
  for (let i = 0; i < count; i++) {
    const date = d.toISOString().slice(0, 10);
    const close = (baseClose + i * 0.1).toFixed(2);
    const open = (baseClose + i * 0.1 - 0.5).toFixed(2);
    const high = (baseClose + i * 0.1 + 1.0).toFixed(2);
    const low = (baseClose + i * 0.1 - 1.0).toFixed(2);
    rows.push([date, open, close, high, low, String(volume)]);
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return rows;
}

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "anchor-cn-hk-test-"));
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

describe("resolveExchangeCutoffState", () => {
  it("distinguishes A-share intraday (14:30 CST) vs post-close (15:10 CST) and weekends", () => {
    const intraday = resolveExchangeCutoffState("a_share", new Date("2026-04-10T14:30:00+08:00"));
    expect(intraday).toEqual({ todayExchangeDate: "2026-04-10", cutoffClosed: false });

    const postClose = resolveExchangeCutoffState("a_share", new Date("2026-04-10T15:10:00+08:00"));
    expect(postClose).toEqual({ todayExchangeDate: "2026-04-10", cutoffClosed: true });

    const saturday = resolveExchangeCutoffState("a_share", new Date("2026-04-11T10:00:00+08:00"));
    expect(saturday).toEqual({ todayExchangeDate: "2026-04-11", cutoffClosed: true });
  });

  it("distinguishes HK intraday (15:30 HKT) vs post-close (16:10 HKT)", () => {
    const intraday = resolveExchangeCutoffState("hk_equity", new Date("2026-04-10T15:30:00+08:00"));
    expect(intraday).toEqual({ todayExchangeDate: "2026-04-10", cutoffClosed: false });

    const postClose = resolveExchangeCutoffState(
      "hk_equity",
      new Date("2026-04-10T16:10:00+08:00"),
    );
    expect(postClose).toEqual({ todayExchangeDate: "2026-04-10", cutoffClosed: true });
  });
});

describe("Tencent quote provider", () => {
  it("decodes GB18030 A-share quote with canonical ticker and upstreamSymbol", async () => {
    // GB18030 bytes for "贵州茅台"
    const moutaiBytes = [0xb9, 0xf3, 0xd6, 0xdd, 0xc3, 0xa9, 0xcc, 0xa8];
    const fieldsAfterName = buildTencentQuoteFields({
      2: "600519",
      3: "1520.50",
      4: "1500.00",
      30: "20260410150000",
      32: "1.37",
      39: "25.40",
      45: "19100.5",
    }).slice(2); // strip leading "~~" (indices 0 and 1)

    const body = buildTencentQuoteBytes('v_sh600519="1~', moutaiBytes, `~${fieldsAfterName}";`);
    const fetchImpl = vi.fn(async () => bytesResponse(body));

    const quote = await fetchTencentQuote("600519.SH", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      skipRateLimit: true,
    });

    expect(quote.provider).toBe("tencent");
    expect(quote.ticker).toBe("600519.SS");
    expect(quote.upstreamSymbol).toBe("sh600519");
    expect(quote.shortName).toBe("贵州茅台");
    expect(quote.price).toBe(1520.5);
    expect(quote.currency).toBe("CNY");
    expect(quote.changePercent).toBe(1.37);
    expect(quote.marketCap).toBeCloseTo(19100.5 * 1e8, 0);
    expect(quote.trailingPE).toBe(25.4);
    expect(quote.marketSymbolKnown).toBe(true);
    expect(quote.marketTimeKnown).toBe(true);
    expect(quote.asOf).toBe(new Date("2026-04-10T15:00:00+08:00").toISOString());
    expect(quote.sourceUrl).toBe("https://gu.qq.com/sh600519");
  });

  it("parses HK quote timestamp and falls back to prevClose for changePercent", async () => {
    const tencentBytes = [0xcc, 0xda, 0xd1, 0xb6, 0xbf, 0xd8, 0xb9, 0xc9]; // 腾讯控股
    const fieldsAfterName = buildTencentQuoteFields({
      2: "00700",
      3: "388.50",
      4: "380.00",
      30: "2026/04/10 16:08:00",
      32: "",
    }).slice(2);

    const body = buildTencentQuoteBytes('v_hk00700="100~', tencentBytes, `~${fieldsAfterName}";`);
    const fetchImpl = vi.fn(async () => bytesResponse(body));

    const quote = await fetchTencentQuote("700.HK", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      skipRateLimit: true,
    });

    expect(quote.ticker).toBe("0700.HK");
    expect(quote.upstreamSymbol).toBe("hk00700");
    expect(quote.shortName).toBe("腾讯控股");
    expect(quote.currency).toBe("HKD");
    expect(quote.changePercent).toBeCloseTo(((388.5 - 380) / 380) * 100, 6);
    expect(quote.asOf).toBe(new Date("2026-04-10T16:08:00+08:00").toISOString());
    expect(quote.sourceUrl).toBe("https://gu.qq.com/hk00700");
  });

  it("rejects BJ A-share, US equities, empty payload, code mismatch, and invalid price", async () => {
    await expect(fetchTencentQuote("830799.BJ", { skipRateLimit: true })).rejects.toThrow(
      DataSourceError,
    );
    await expect(fetchTencentQuote("AAPL", { skipRateLimit: true })).rejects.toThrow(
      DataSourceError,
    );

    const emptyFetch = vi.fn(async () => new Response('v_sh600519="";', { status: 200 }));
    await expect(
      fetchTencentQuote("600519.SS", {
        fetchImpl: emptyFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);

    const mismatchPayload = buildTencentQuoteFields({ 1: "Wrong", 2: "000001", 3: "10.00" });
    const mismatchFetch = vi.fn(
      async () => new Response(`v_sh600519="${mismatchPayload}";`, { status: 200 }),
    );
    await expect(
      fetchTencentQuote("600519.SS", {
        fetchImpl: mismatchFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);

    const zeroPricePayload = buildTencentQuoteFields({ 1: "Moutai", 2: "600519", 3: "0" });
    const zeroPriceFetch = vi.fn(
      async () => new Response(`v_sh600519="${zeroPricePayload}";`, { status: 200 }),
    );
    await expect(
      fetchTencentQuote("600519.SS", {
        fetchImpl: zeroPriceFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);
  });
});

describe("Tencent price history provider (TP-01 ~ TP-05)", () => {
  it("TP-01: returns dual-column unadjusted + hfq adjusted OHLC and converts A-share lots to shares", async () => {
    const fetchImpl = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes("/fqkline/get")) {
        return jsonResponse({
          code: 0,
          data: {
            sh600519: {
              hfqday: [
                ["2026-04-08", "2980.00", "3000.00", "3020.00", "2960.00", "12000"],
                ["2026-04-09", "3000.00", "3060.00", "3080.00", "2990.00", "15000"],
              ],
            },
          },
        });
      }
      return jsonResponse({
        code: 0,
        data: {
          sh600519: {
            day: [
              ["2026-04-08", "1490.00", "1500.00", "1510.00", "1480.00", "12000"],
              ["2026-04-09", "1500.00", "1530.00", "1540.00", "1495.00", "15000"],
            ],
          },
        },
      });
    });

    const result = await fetchTencentPriceHistory("600519.SH", {
      range: "1mo",
      interval: "1d",
      now: () => new Date("2026-04-10T15:10:00+08:00"),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      skipRateLimit: true,
    });

    expect(result.provider).toBe("tencent");
    expect(result.ticker).toBe("600519.SS");
    expect(result.upstreamSymbol).toBe("sh600519");
    expect(result.currency).toBe("CNY");
    expect(result.volumeUnit).toBe("shares");
    expect(result.priceBasis).toBe("provider_close");
    expect(result.sourceUrl).toBe("https://gu.qq.com/sh600519");

    // Unadjusted close & A-share lots * 100 -> shares
    expect(result.closes).toEqual([1500, 1530]);
    expect(result.volumes).toEqual([1_200_000, 1_500_000]);

    // Adjusted closes and proportional OHLC scaling (factor = 3000/1500 = 2.0)
    expect(result.adjusted?.priceBasis).toBe("split_dividend_adjusted");
    expect(result.adjusted?.closes).toEqual([3000, 3060]);
    expect(result.adjusted?.opens).toEqual([2980, 3000]);
    expect(result.adjusted?.highs).toEqual([3020, 3080]);
    expect(result.adjusted?.lows).toEqual([2960, 2990]);
    expect(result.adjusted?.coverage.missingAdjustedDates).toEqual([]);
  });

  it("TP-02: keeps HK volumes in shares without multiplying by 100 and pads to hk00700", async () => {
    const requestedUrls: string[] = [];
    const fetchImpl = vi.fn(async (input: string | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("/fqkline/get")) {
        return jsonResponse({
          code: 0,
          data: {
            hk00700: {
              hfqday: [["2026-04-09", "400.00", "420.00", "425.00", "398.00", "18500000"]],
            },
          },
        });
      }
      return jsonResponse({
        code: 0,
        data: {
          hk00700: {
            day: [["2026-04-09", "380.00", "390.00", "395.00", "378.00", "18500000"]],
          },
        },
      });
    });

    const result = await fetchTencentPriceHistory("0700.HK", {
      range: "5d",
      now: () => new Date("2026-04-10T16:15:00+08:00"),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      skipRateLimit: true,
    });

    expect(result.ticker).toBe("0700.HK");
    expect(result.upstreamSymbol).toBe("hk00700");
    expect(result.currency).toBe("HKD");
    expect(result.volumes).toEqual([18_500_000]);
    expect(requestedUrls.every((u) => decodeURIComponent(u).includes("hk00700"))).toBe(true);
  });

  it("TP-03: paginates backward across >500 bars, deduplicates, sorts ascending, and throws on code !== 0", async () => {
    const page2Rows = generateDailyRows("2024-06-01", 500, 100, 1000); // 2024-06-01 .. 2025-10-13
    const page1Rows = generateDailyRows("2023-01-01", 200, 80, 900); // earlier page

    const rawRequests: string[] = [];
    const fetchImpl = vi.fn(async (input: string | URL) => {
      const url = decodeURIComponent(String(input));
      if (url.includes("/fqkline/get")) {
        return jsonResponse({
          code: 0,
          data: {
            sh600519: {
              hfqday: url.includes("2024-05-31") ? page1Rows : page2Rows,
            },
          },
        });
      }
      rawRequests.push(url);
      if (url.includes("2024-05-31")) {
        return jsonResponse({ code: 0, data: { sh600519: { day: page1Rows } } });
      }
      return jsonResponse({ code: 0, data: { sh600519: { day: page2Rows } } });
    });

    const result = await fetchTencentPriceHistory("600519.SS", {
      range: "5y",
      now: () => new Date("2026-04-10T16:00:00+08:00"),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      skipRateLimit: true,
    });

    expect(rawRequests).toHaveLength(2);
    expect(rawRequests[0]).toContain("2026-04-10,500");
    expect(rawRequests[1]).toContain("2024-05-31,500");
    expect(result.dates).toHaveLength(700);
    expect(result.dates[0]).toBe("2023-01-01");
    expect(result.dates.at(-1)).toBe(page2Rows.at(-1)?.[0]);

    // Verify code !== 0 on page 2 fails the entire request without silently truncating
    const errorFetch = vi.fn(async (input: string | URL) => {
      const url = decodeURIComponent(String(input));
      if (url.includes("2024-05-31")) {
        return jsonResponse({ code: -1, msg: "rate limited" });
      }
      return jsonResponse({ code: 0, data: { sh600519: { day: page2Rows } } });
    });

    await expect(
      fetchTencentPriceHistory("600519.SS", {
        range: "5y",
        now: () => new Date("2026-04-10T16:00:00+08:00"),
        fetchImpl: errorFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);

    // Enforces 12-page hard cap when upstream keeps returning 500 bars per page
    let rawPageCalls = 0;
    const capFetch = vi.fn(async (input: string | URL) => {
      const url = decodeURIComponent(String(input));
      if (url.includes("/fqkline/get")) {
        return jsonResponse({ code: 0, data: { sh600519: { hfqday: [] } } });
      }
      rawPageCalls += 1;
      const startYear = 2025 - rawPageCalls * 2;
      const rows = generateDailyRows(`${startYear}-01-01`, 500, 100, 1000);
      return jsonResponse({ code: 0, data: { sh600519: { day: rows } } });
    });

    await fetchTencentPriceHistory("600519.SS", {
      range: "max",
      now: () => new Date("2026-04-10T16:00:00+08:00"),
      fetchImpl: capFetch as unknown as typeof fetch,
      skipRateLimit: true,
    });
    expect(rawPageCalls).toBe(12);

    // Stops immediately if upstream repeats identical earliest date (anti-infinite-loop guard)
    let loopCalls = 0;
    const staticRows = generateDailyRows("2024-06-01", 500, 100, 1000);
    const loopFetch = vi.fn(async (input: string | URL) => {
      const url = decodeURIComponent(String(input));
      if (url.includes("/fqkline/get")) {
        return jsonResponse({ code: 0, data: { sh600519: { hfqday: [] } } });
      }
      loopCalls += 1;
      return jsonResponse({ code: 0, data: { sh600519: { day: staticRows } } });
    });

    await fetchTencentPriceHistory("600519.SS", {
      range: "5y",
      now: () => new Date("2026-04-10T16:00:00+08:00"),
      fetchImpl: loopFetch as unknown as typeof fetch,
      skipRateLimit: true,
    });
    expect(loopCalls).toBe(2);
  });

  it("TP-04: marks adjusted close as null and records missingAdjustedDates when hfq fails or <= 0", async () => {
    const fetchImpl = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes("/fqkline/get")) {
        return jsonResponse({
          code: 0,
          data: {
            sh600519: {
              hfqday: [
                ["2026-04-08", "2980.00", "3000.00", "3020.00", "2960.00", "1000"],
                ["2026-04-09", "0", "0", "0", "0", "1000"], // invalid hfq <= 0
              ],
            },
          },
        });
      }
      return jsonResponse({
        code: 0,
        data: {
          sh600519: {
            day: [
              ["2026-04-08", "1490.00", "1500.00", "1510.00", "1480.00", "1000"],
              ["2026-04-09", "1500.00", "1520.00", "1530.00", "1490.00", "1200"],
            ],
          },
        },
      });
    });

    const partialResult = await fetchTencentPriceHistory("600519.SS", {
      range: "5d",
      now: () => new Date("2026-04-10T16:00:00+08:00"),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      skipRateLimit: true,
    });

    expect(partialResult.closes).toEqual([1500, 1520]);
    expect(partialResult.adjusted?.closes).toEqual([3000, null]);
    expect(partialResult.adjusted?.opens).toEqual([2980, null]);
    expect(partialResult.adjusted?.coverage.missingAdjustedDates).toEqual(["2026-04-09"]);

    // Complete hfq endpoint failure still preserves unadjusted bars
    const hfqDownFetch = vi.fn(async (input: string | URL) => {
      if (String(input).includes("/fqkline/get")) {
        return new Response("upstream error", { status: 502 });
      }
      return jsonResponse({
        code: 0,
        data: {
          sh600519: {
            day: [["2026-04-08", "1490.00", "1500.00", "1510.00", "1480.00", "1000"]],
          },
        },
      });
    });

    const fallbackResult = await fetchTencentPriceHistory("600519.SS", {
      range: "5d",
      now: () => new Date("2026-04-10T16:00:00+08:00"),
      fetchImpl: hfqDownFetch as unknown as typeof fetch,
      skipRateLimit: true,
    });

    expect(fallbackResult.closes).toEqual([1500]);
    expect(fallbackResult.adjusted?.closes).toEqual([null]);
    expect(fallbackResult.adjusted?.coverage.missingAdjustedDates).toEqual(["2026-04-08"]);
  });

  it("TP-05: excludes intraday A-share & HK bars as incomplete and persists cutoffClosed to Parquet", async () => {
    const cacheDir = await makeTempDir();
    const makeFetch = (code: string) =>
      vi.fn(async (input: string | URL) => {
        const isHfq = String(input).includes("/fqkline/get");
        const rows = [
          ["2026-04-08", "100.00", "102.00", "103.00", "99.00", "5000"],
          ["2026-04-09", "102.00", "104.00", "105.00", "101.00", "6000"],
          ["2026-04-10", "104.00", "106.00", "107.00", "103.00", "3000"],
        ];
        return jsonResponse({
          code: 0,
          data: { [code]: isHfq ? { hfqday: rows } : { day: rows } },
        });
      });

    // 1. A-share intraday (14:30 CST)
    const intradayA = await fetchTencentPriceHistory("600519.SS", {
      range: "5d",
      now: () => new Date("2026-04-10T14:30:00+08:00"),
      parquetCacheDir: cacheDir,
      fetchImpl: makeFetch("sh600519") as unknown as typeof fetch,
      skipRateLimit: true,
    });

    expect(intradayA.status).toEqual(["final", "provisional", "incomplete"]);
    expect(intradayA.adjusted?.dates).toEqual(["2026-04-08", "2026-04-09"]);
    expect(intradayA.adjusted?.coverage.excludedDates).toEqual(["2026-04-10"]);

    const store = new ParquetPriceStore({ cacheDir, provider: "tencent" });
    const cachedIntraday = await store.readPriceHistory(
      "600519.SS",
      "5d",
      new Date("2026-04-10T14:35:00+08:00"),
    );
    expect(cachedIntraday?.metadata.provider).toBe("tencent");
    expect(cachedIntraday?.metadata.cutoffClosed).toBe(false);
    expect(cachedIntraday?.filePath).toContain(`${path.sep}tencent${path.sep}600519.SS.parquet`);

    // 1b. Same-day post-close read bypasses intraday cache (cutoffClosed: false) to fetch closing bar
    const refreshFetch = makeFetch("sh600519");
    const refreshedAfterClose = await fetchTencentPriceHistory("600519.SS", {
      range: "5d",
      now: () => new Date("2026-04-10T15:10:00+08:00"),
      parquetCacheDir: cacheDir,
      fetchImpl: refreshFetch as unknown as typeof fetch,
      skipRateLimit: true,
    });
    expect(refreshFetch).toHaveBeenCalled();
    expect(refreshedAfterClose.status).toEqual(["final", "final", "provisional"]);
    expect(refreshedAfterClose.adjusted?.dates).toEqual(["2026-04-08", "2026-04-09", "2026-04-10"]);

    // 2. A-share post-close (15:10 CST) in fresh cache dir -> provisional & cutoffClosed === true
    const postCloseDir = await makeTempDir();
    const postFetch = makeFetch("sh600519");
    const postCloseA = await fetchTencentPriceHistory("600519.SS", {
      range: "5d",
      now: () => new Date("2026-04-10T15:10:00+08:00"),
      parquetCacheDir: postCloseDir,
      fetchImpl: postFetch as unknown as typeof fetch,
      skipRateLimit: true,
    });

    expect(postCloseA.status).toEqual(["final", "final", "provisional"]);
    expect(postCloseA.adjusted?.dates).toEqual(["2026-04-08", "2026-04-09", "2026-04-10"]);
    expect(postCloseA.adjusted?.coverage.excludedDates).toEqual([]);

    const postStore = new ParquetPriceStore({ cacheDir: postCloseDir, provider: "tencent" });
    const cachedPost = await postStore.readPriceHistory(
      "600519.SS",
      "5d",
      new Date("2026-04-10T15:15:00+08:00"),
    );
    expect(cachedPost?.metadata.cutoffClosed).toBe(true);

    // 3. Subsequent read hits Parquet cache without network calls
    const cachedHit = await fetchTencentPriceHistory("600519.SS", {
      range: "5d",
      now: () => new Date("2026-04-10T15:20:00+08:00"),
      parquetCacheDir: postCloseDir,
      fetchImpl: vi.fn(() => {
        throw new Error("should not call network on cache hit");
      }) as unknown as typeof fetch,
      skipRateLimit: true,
    });
    expect(cachedHit.dates).toEqual(["2026-04-08", "2026-04-09", "2026-04-10"]);
    expect(cachedHit.provider).toBe("tencent");

    // 4. HK intraday (15:30 HKT) vs post-close (16:10 HKT)
    const intradayHk = await fetchTencentPriceHistory("0700.HK", {
      range: "5d",
      now: () => new Date("2026-04-10T15:30:00+08:00"),
      fetchImpl: makeFetch("hk00700") as unknown as typeof fetch,
      skipRateLimit: true,
    });
    expect(intradayHk.status).toEqual(["final", "provisional", "incomplete"]);
    expect(intradayHk.adjusted?.coverage.excludedDates).toEqual(["2026-04-10"]);

    const postCloseHk = await fetchTencentPriceHistory("0700.HK", {
      range: "5d",
      now: () => new Date("2026-04-10T16:10:00+08:00"),
      fetchImpl: makeFetch("hk00700") as unknown as typeof fetch,
      skipRateLimit: true,
    });
    expect(postCloseHk.status).toEqual(["final", "final", "provisional"]);
    expect(postCloseHk.adjusted?.coverage.excludedDates).toEqual([]);
  });

  it("rejects non-1d intervals, unsupported BJ symbol, and empty bar responses", async () => {
    await expect(
      fetchTencentPriceHistory("600519.SS", { interval: "1wk", skipRateLimit: true }),
    ).rejects.toThrow(DataSourceError);

    await expect(
      fetchTencentPriceHistory("830799.BJ", { interval: "1d", skipRateLimit: true }),
    ).rejects.toThrow(DataSourceError);

    const emptyFetch = vi.fn(async () =>
      jsonResponse({ code: 0, data: { sh600519: { day: [] } } }),
    );
    await expect(
      fetchTencentPriceHistory("600519.SS", {
        fetchImpl: emptyFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);
  });
});

describe("Eastmoney quote, history & search providers (EM-01 ~ EM-03)", () => {
  it("fetches Eastmoney quote for A-share (including BJ) and HK with precision scaling", async () => {
    const fetchImpl = vi.fn(async (input: string | URL) => {
      const url = decodeURIComponent(String(input));
      if (url.includes("secid=0.830799")) {
        return jsonResponse({
          rc: 0,
          data: {
            f43: 12345,
            f57: "830799",
            f58: "北交测试",
            f59: 3,
            f60: 12000,
            f116: 5_000_000_000,
            f124: 1775804400,
            f162: 1850,
            f170: "-",
          },
        });
      }
      return jsonResponse({
        rc: 0,
        data: {
          f43: 38840,
          f57: "00700",
          f58: "腾讯控股",
          f59: 2,
          f60: 38500,
          f116: 3_600_000_000_000,
          f124: 1775808480,
          f162: 1920,
          f170: 88,
        },
      });
    });

    const bjQuote = await fetchEastmoneyQuote("830799.BJ", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      skipRateLimit: true,
    });
    expect(bjQuote.provider).toBe("eastmoney");
    expect(bjQuote.ticker).toBe("830799.BJ");
    expect(bjQuote.upstreamSymbol).toBe("0.830799");
    expect(bjQuote.price).toBeCloseTo(12.345, 6);
    expect(bjQuote.changePercent).toBeCloseTo(((12.345 - 12) / 12) * 100, 6);
    expect(bjQuote.trailingPE).toBe(18.5);
    expect(bjQuote.sourceUrl).toBe("https://quote.eastmoney.com/bj830799.html");

    const hkQuote = await fetchEastmoneyQuote("0700.HK", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      skipRateLimit: true,
    });
    expect(hkQuote.ticker).toBe("0700.HK");
    expect(hkQuote.upstreamSymbol).toBe("116.00700");
    expect(hkQuote.price).toBe(388.4);
    expect(hkQuote.changePercent).toBe(0.88);
    expect(hkQuote.currency).toBe("HKD");
    expect(hkQuote.sourceUrl).toBe("https://quote.eastmoney.com/hk/00700.html");

    // Rejects US equity, error responses, code mismatch, and invalid price
    await expect(fetchEastmoneyQuote("AAPL", { skipRateLimit: true })).rejects.toThrow(
      DataSourceError,
    );
    const badFetch = vi.fn(async () => jsonResponse({ rc: 102, data: null }));
    await expect(
      fetchEastmoneyQuote("600519.SS", {
        fetchImpl: badFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);

    const mismatchFetch = vi.fn(async () =>
      jsonResponse({ rc: 0, data: { f43: 150000, f57: "000001", f59: 2 } }),
    );
    await expect(
      fetchEastmoneyQuote("600519.SS", {
        fetchImpl: mismatchFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);

    const invalidPriceFetch = vi.fn(async () =>
      jsonResponse({ rc: 0, data: { f43: "-", f57: "600519", f59: 2 } }),
    );
    await expect(
      fetchEastmoneyQuote("600519.SS", {
        fetchImpl: invalidPriceFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);

    // Missing f124 timestamp falls back to now() with marketTimeKnown: false
    const fixedNow = new Date("2026-04-10T07:00:00.000Z");
    const noTimeFetch = vi.fn(async () =>
      jsonResponse({ rc: 0, data: { f43: 150000, f57: "600519", f58: "", f124: "-" } }),
    );
    const noTimeQuote = await fetchEastmoneyQuote("600519.SS", {
      now: () => fixedNow,
      fetchImpl: noTimeFetch as unknown as typeof fetch,
      skipRateLimit: true,
    });
    expect(noTimeQuote.marketTimeKnown).toBe(false);
    expect(noTimeQuote.asOf).toBe(fixedNow.toISOString());
    expect(noTimeQuote.shortName).toBeNull();
  });

  it("handles Eastmoney fqt=2 failure, abort propagation, rc errors, max range, and cache hit", async () => {
    const cacheDir = await makeTempDir();
    const seenUrls: string[] = [];
    const hfqFailFetch = vi.fn(async (input: string | URL) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.includes("fqt=2")) {
        return new Response("upstream error", { status: 500 });
      }
      return jsonResponse({
        rc: 0,
        data: {
          code: "600519",
          klines: [
            "bad-row",
            "2026-04-08,1490.00,1500.00,1510.00,1485.00,10000,150000000",
            "2026-04-12,1500.00,1510.00,1520.00,1495.00,10000,150000000", // future date > cutoff
          ],
        },
      });
    });

    const maxResult = await fetchEastmoneyPriceHistory("600519.SS", {
      range: "max",
      interval: "1d",
      now: () => new Date("2026-04-10T16:00:00+08:00"),
      parquetCacheDir: cacheDir,
      fetchImpl: hfqFailFetch as unknown as typeof fetch,
      skipRateLimit: true,
    });

    expect(seenUrls[0]).toContain("beg=0");
    expect(maxResult.adjusted?.closes).toEqual([null]);
    expect(maxResult.adjusted?.coverage.missingAdjustedDates).toEqual(["2026-04-08"]);
    expect(maxResult.adjusted?.coverage.excludedDates).toEqual(["2026-04-12"]);

    // Subsequent call hits Eastmoney Parquet cache without network
    const hit = await fetchEastmoneyPriceHistory("600519.SS", {
      range: "max",
      interval: "1d",
      now: () => new Date("2026-04-10T16:05:00+08:00"),
      parquetCacheDir: cacheDir,
      fetchImpl: vi.fn(() => {
        throw new Error("should not call network");
      }) as unknown as typeof fetch,
      skipRateLimit: true,
    });
    expect(hit.provider).toBe("eastmoney");
    expect(hit.dates).toEqual(["2026-04-08"]);

    // Abort during fqt=2 rethrows instead of swallowing
    const controller = new AbortController();
    const abortFetch = vi.fn(async (input: string | URL) => {
      if (String(input).includes("fqt=2")) {
        controller.abort();
        throw new Error("aborted");
      }
      return jsonResponse({
        rc: 0,
        data: {
          code: "600519",
          klines: ["2026-04-08,1490.00,1500.00,1510.00,1485.00,10000,150000000"],
        },
      });
    });
    await expect(
      fetchEastmoneyPriceHistory("600519.SS", {
        signal: controller.signal,
        fetchImpl: abortFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);

    // rc !== 0 and empty klines throw DataSourceError
    const rcErrFetch = vi.fn(async () => jsonResponse({ rc: -1, data: null }));
    await expect(
      fetchEastmoneyPriceHistory("600519.SS", {
        fetchImpl: rcErrFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);

    const emptyKlinesFetch = vi.fn(async () => jsonResponse({ rc: 0, data: { klines: [] } }));
    await expect(
      fetchEastmoneyPriceHistory("600519.SS", {
        fetchImpl: emptyKlinesFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);
  });

  it("rejects mismatched data.code and skips Parquet write when data.code is missing in Eastmoney history", async () => {
    const mismatchCacheDir = await makeTempDir();
    const mismatchFetch = vi.fn(async () =>
      jsonResponse({
        rc: 0,
        data: {
          code: "000001",
          klines: ["2026-04-08,1490.00,1500.00,1510.00,1485.00,10000,150000000"],
        },
      }),
    );

    await expect(
      fetchEastmoneyPriceHistory("600519.SS", {
        range: "5d",
        now: () => new Date("2026-04-10T16:00:00+08:00"),
        parquetCacheDir: mismatchCacheDir,
        fetchImpl: mismatchFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);

    const mismatchStore = new ParquetPriceStore({
      cacheDir: mismatchCacheDir,
      provider: "eastmoney",
    });
    expect(
      await mismatchStore.readPriceHistory(
        "600519.SS",
        "5d",
        new Date("2026-04-10T16:05:00+08:00"),
      ),
    ).toBeNull();

    // Missing data.code -> marketSymbolKnown === false and never persisted to Parquet
    const missingCodeCacheDir = await makeTempDir();
    const missingCodeFetch = vi.fn(async () =>
      jsonResponse({
        rc: 0,
        data: {
          klines: ["2026-04-08,1490.00,1500.00,1510.00,1485.00,10000,150000000"],
        },
      }),
    );

    const missingCodeResult = await fetchEastmoneyPriceHistory("600519.SS", {
      range: "5d",
      now: () => new Date("2026-04-10T16:00:00+08:00"),
      parquetCacheDir: missingCodeCacheDir,
      fetchImpl: missingCodeFetch as unknown as typeof fetch,
      skipRateLimit: true,
    });

    expect(missingCodeResult.marketSymbolKnown).toBe(false);
    expect(missingCodeResult.closes).toEqual([1500]);

    const missingCodeStore = new ParquetPriceStore({
      cacheDir: missingCodeCacheDir,
      provider: "eastmoney",
    });
    expect(
      await missingCodeStore.readPriceHistory(
        "600519.SS",
        "5d",
        new Date("2026-04-10T16:05:00+08:00"),
      ),
    ).toBeNull();
  });

  it("EM-01: parses Eastmoney daily & weekly dual-column klines (fqt=0 + fqt=2) with volume normalization", async () => {
    const fetchImpl = vi.fn(async (input: string | URL) => {
      const url = String(input);
      const isHfq = url.includes("fqt=2");
      const isWeekly = url.includes("klt=102");
      if (isWeekly) {
        return jsonResponse({
          rc: 0,
          data: {
            code: "600519",
            klines: isHfq
              ? [
                  "2026-03-27,2900.00,3000.00,3040.00,2880.00,50000,100000000",
                  "2026-04-03,3000.00,3100.00,3150.00,2980.00,60000,120000000",
                ]
              : [
                  "2026-03-27,1450.00,1500.00,1520.00,1440.00,50000,100000000",
                  "2026-04-03,1500.00,1550.00,1575.00,1490.00,60000,120000000",
                ],
          },
        });
      }
      return jsonResponse({
        rc: 0,
        data: {
          code: "00700",
          klines: isHfq
            ? ["2026-04-08,400.00,410.00,415.00,395.00,12000000,4500000000"]
            : ["2026-04-08,380.00,390.00,395.00,375.00,12000000,4500000000"],
        },
      });
    });

    const weeklyA = await fetchEastmoneyPriceHistory("600519.SH", {
      range: "3mo",
      interval: "1wk",
      now: () => new Date("2026-04-10T16:00:00+08:00"),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      skipRateLimit: true,
    });
    expect(weeklyA.provider).toBe("eastmoney");
    expect(weeklyA.ticker).toBe("600519.SS");
    expect(weeklyA.upstreamSymbol).toBe("1.600519");
    expect(weeklyA.interval).toBe("1wk");
    expect(weeklyA.perYear).toBe(52);
    expect(weeklyA.volumes).toEqual([5_000_000, 6_000_000]); // hands * 100
    expect(weeklyA.adjusted?.closes[0]).toBe(3000);
    expect(weeklyA.adjusted?.opens[0]).toBe(2900);

    const dailyHk = await fetchEastmoneyPriceHistory("0700.HK", {
      range: "5d",
      interval: "1d",
      now: () => new Date("2026-04-10T16:15:00+08:00"),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      skipRateLimit: true,
    });
    expect(dailyHk.ticker).toBe("0700.HK");
    expect(dailyHk.upstreamSymbol).toBe("116.00700");
    expect(dailyHk.volumes).toEqual([12_000_000]); // HK stays in shares
    expect(dailyHk.adjusted?.closes).toEqual([410]);

    // Rejects unsupported interval 5d
    await expect(
      fetchEastmoneyPriceHistory("600519.SS", { interval: "5d", skipRateLimit: true }),
    ).rejects.toThrow(DataSourceError);
  });

  it("EM-03: excludes intraday Eastmoney bars and isolates Parquet cache under eastmoney/", async () => {
    const cacheDir = await makeTempDir();
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        rc: 0,
        data: {
          code: "600519",
          klines: [
            "2026-04-06,1490.00,1500.00,1510.00,1485.00,10000,150000000",
            "2026-04-09,1500.00,1510.00,1520.00,1495.00,11000,165000000",
            "2026-04-10,1510.00,1525.00,1530.00,1505.00,5000,76000000",
          ],
        },
      }),
    );

    const result = await fetchEastmoneyPriceHistory("600519.SS", {
      range: "5d",
      interval: "1d",
      now: () => new Date("2026-04-10T14:15:00+08:00"),
      parquetCacheDir: cacheDir,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      skipRateLimit: true,
    });

    expect(result.status).toEqual(["final", "provisional", "incomplete"]);
    expect(result.adjusted?.dates).toEqual(["2026-04-06", "2026-04-09"]);
    expect(result.adjusted?.coverage.excludedDates).toEqual(["2026-04-10"]);
    // 2026-04-07 and 2026-04-08 are weekdays between 04-06 and 04-09
    expect(result.adjusted?.coverage.possibleGapDates).toEqual(["2026-04-07", "2026-04-08"]);

    const store = new ParquetPriceStore({ cacheDir, provider: "eastmoney" });
    const cached = await store.readPriceHistory(
      "600519.SS",
      "5d",
      new Date("2026-04-10T14:20:00+08:00"),
    );
    expect(cached?.metadata.provider).toBe("eastmoney");
    expect(cached?.metadata.cutoffClosed).toBe(false);
    expect(cached?.filePath).toContain(`${path.sep}eastmoney${path.sep}600519.SS.parquet`);

    // Tencent store must NOT see Eastmoney's cache
    const tencentStore = new ParquetPriceStore({ cacheDir, provider: "tencent" });
    const crossRead = await tencentStore.readPriceHistory(
      "600519.SS",
      "5d",
      new Date("2026-04-10T14:20:00+08:00"),
    );
    expect(crossRead).toBeNull();
  });

  it("EM-02: normalizes Eastmoney search results and filters unsafe/overlong names and unsupported markets", async () => {
    expect(EASTMONEY_SEARCH_SOURCE_URL).toBe("https://quote.eastmoney.com/center/");
    expect(await searchEastmoneySymbols("   ", { skipRateLimit: true })).toEqual([]);

    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        QuotationCodeTable: {
          Data: [
            { Code: "600519", Name: "贵州茅台", MktNum: "1", SecurityTypeName: "沪A" },
            { Code: "600519", Name: "贵州茅台重复", MktNum: "1", SecurityTypeName: "沪A" },
            { Code: "00700", Name: "腾讯控股", MktNum: "116", SecurityTypeName: "港股" },
            { Code: "830799", Name: "北交标的", MktNum: "0", SecurityTypeName: "京A" },
            {
              Code: "000001",
              Name: "<script>alert(1)</script>",
              MktNum: "0",
              SecurityTypeName: "深A",
            },
            { Code: "BRK_B", Name: "A".repeat(250), MktNum: "106", SecurityTypeName: "美股" },
            { Code: "110001", Name: "可转债", MktNum: "99", SecurityTypeName: "债券" },
          ],
        },
      }),
    );

    const results = await searchEastmoneySymbols("茅台", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      skipRateLimit: true,
    });

    expect(results).toEqual([
      { symbol: "600519.SS", name: "贵州茅台", exchange: "SSE", provider: "eastmoney" },
      { symbol: "0700.HK", name: "腾讯控股", exchange: "HKEX", provider: "eastmoney" },
      { symbol: "830799.BJ", name: "北交标的", exchange: "BSE", provider: "eastmoney" },
      // Unsafe XSS name and overlong >200 char name are stripped while valid symbols are retained
      { symbol: "000001.SZ", exchange: "SZSE", provider: "eastmoney" },
      { symbol: "BRK-B", exchange: "NYSE", provider: "eastmoney" },
    ]);

    // NASDAQ (105), AMEX (107), count cap, and malformed items
    const extraFetch = vi.fn(async () =>
      jsonResponse({
        QuotationCodeTable: {
          Data: [
            null,
            { Code: "", MktNum: "1" },
            { Code: "AAPL", Name: "Apple", MktNum: "105" },
            { Code: "SPY", Name: "SPDR", MktNum: "107" },
            { Code: "600519", Name: "Moutai", MktNum: "1" },
          ],
        },
      }),
    );
    const capped = await searchEastmoneySymbols("a", {
      count: 2,
      fetchImpl: extraFetch as unknown as typeof fetch,
      skipRateLimit: true,
    });
    expect(capped).toEqual([
      { symbol: "AAPL", name: "Apple", exchange: "NASDAQ", provider: "eastmoney" },
      { symbol: "SPY", name: "SPDR", exchange: "AMEX", provider: "eastmoney" },
    ]);

    // Non-array Data returns []
    const emptyDataFetch = vi.fn(async () => jsonResponse({ QuotationCodeTable: { Data: null } }));
    expect(
      await searchEastmoneySymbols("none", {
        fetchImpl: emptyDataFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).toEqual([]);
  });
});

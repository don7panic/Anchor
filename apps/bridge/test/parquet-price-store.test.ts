import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { asyncBufferFromFile, parquetReadObjects } from "hyparquet";
import { parquetWriteBuffer } from "hyparquet-writer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnchorRepository } from "../src/db/repository.js";
import { riskOf } from "../src/mcp/compute/risk.js";
import { PassthroughMcpProxy } from "../src/mcp/passthrough-proxy.js";
import { DataSourceError } from "../src/mcp/providers/data-source-error.js";
import {
  ParquetPriceStore,
  resolveDefaultParquetCacheDir,
  sanitizeParquetProvider,
  sanitizeParquetTicker,
} from "../src/mcp/providers/parquet-price-store.js";
import { fetchYahooSummary } from "../src/mcp/providers/yahoo-summary.js";
import { type YahooFinanceClient, fetchYahooPriceHistory } from "../src/mcp/providers/yahoo.js";
import { AnchorMcpHttpServer, MAX_MCP_PREVIEW_BYTES } from "../src/mcp/server.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "anchor-parquet-test-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeEquityProfileFixture(ticker: string) {
  return {
    price: {
      symbol: ticker,
      quoteType: "EQUITY",
      currency: "USD",
      regularMarketTime: new Date("2026-12-21T20:00:00Z"),
      shortName: `${ticker} Corp`,
      longName: `${ticker} Corporation`,
      marketCap: 3_000_000_000_000,
    },
    assetProfile: {
      sector: "Technology",
      industry: "Semiconductors",
      country: "United States",
      fullTimeEmployees: 29600,
      longBusinessSummary: "GPU and accelerated computing.",
    },
    summaryProfile: {
      sector: "Technology",
      industry: "Semiconductors",
      country: "United States",
      fullTimeEmployees: 29600,
      longBusinessSummary: "GPU and accelerated computing.",
    },
    summaryDetail: {
      trailingPE: 45.2,
      forwardPE: 32.1,
      priceToSalesTrailing12Months: 25.4,
      beta: 1.6,
      marketCap: 3_000_000_000_000,
      dividendRate: 0.04,
      dividendYield: 0.0003,
      payoutRatio: 0.01,
      currency: "USD",
    },
    defaultKeyStatistics: {
      enterpriseValue: 2_980_000_000_000,
      forwardPE: 32.1,
      priceToBook: 40.5,
      enterpriseToRevenue: 25.2,
      enterpriseToEbitda: 38.0,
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
  };
}

function makeEquityEstimatesFixture(ticker: string) {
  const forecast = (period: string, endDate: string, eps: number, rev: number) => ({
    period,
    endDate: new Date(endDate),
    earningsEstimate: {
      avg: eps,
      low: eps - 0.1,
      high: eps + 0.1,
      yearAgoEps: eps * 0.8,
      numberOfAnalysts: 35,
      growth: 0.25,
      earningsCurrency: "USD",
    },
    revenueEstimate: {
      avg: rev,
      low: rev * 0.95,
      high: rev * 1.05,
      yearAgoRevenue: rev * 0.7,
      numberOfAnalysts: 34,
      growth: 0.4,
      revenueCurrency: "USD",
    },
    epsTrend: {
      current: eps,
      "7daysAgo": eps - 0.01,
      "30daysAgo": eps - 0.02,
      "60daysAgo": eps - 0.03,
      "90daysAgo": eps - 0.05,
      epsTrendCurrency: "USD",
    },
    epsRevisions: {
      upLast7days: 2,
      upLast30days: 10,
      upLast90days: 25,
      downLast7Days: 0,
      downLast30days: 1,
      downLast90days: 2,
      epsRevisionsCurrency: "USD",
    },
  });
  const rec = (period: string) => ({
    period,
    strongBuy: 20,
    buy: 25,
    hold: 4,
    sell: 0,
    strongSell: 0,
  });
  const hist = (period: string, quarter: string) => ({
    period,
    quarter: new Date(quarter),
    epsActual: 0.81,
    epsEstimate: 0.75,
    epsDifference: 0.06,
    surprisePercent: 0.08,
    currency: "USD",
  });

  return {
    price: makeEquityProfileFixture(ticker).price,
    financialData: {
      targetLowPrice: 130,
      targetMeanPrice: 170,
      targetMedianPrice: 175,
      targetHighPrice: 220,
      numberOfAnalystOpinions: 50,
      recommendationMean: 1.4,
      recommendationKey: "strong_buy",
    },
    earningsTrend: {
      defaultMethodology: "nongaap",
      trend: [
        forecast("0q", "2027-01-25", 0.85, 38_000_000_000),
        forecast("+1q", "2027-04-26", 0.92, 42_000_000_000),
        forecast("0y", "2027-01-25", 2.95, 130_000_000_000),
        forecast("+1y", "2028-01-25", 4.15, 185_000_000_000),
      ],
    },
    recommendationTrend: {
      trend: [rec("0m"), rec("-1m"), rec("-2m"), rec("-3m")],
    },
    earningsHistory: {
      defaultMethodology: "nongaap",
      history: [
        hist("-1q", "2026-10-25"),
        hist("-2q", "2026-07-25"),
        hist("-3q", "2026-04-25"),
        hist("-4q", "2026-01-25"),
      ],
    },
    calendarEvents: {
      earnings: {
        earningsDate: [new Date("2027-02-25")],
        earningsCallDate: [new Date("2027-02-25")],
        isEarningsDateEstimate: true,
        earningsAverage: 0.85,
        earningsLow: 0.78,
        earningsHigh: 0.92,
        revenueAverage: 38_000_000_000,
        revenueLow: 36_000_000_000,
        revenueHigh: 40_000_000_000,
        defaultMethodology: "nongaap",
      },
    },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("ParquetPriceStore", () => {
  it("isolates default directory in test mode and handles ticker sanitization against path traversal", () => {
    expect(resolveDefaultParquetCacheDir()).toBeNull();

    const dir = makeTempDir();
    const store = new ParquetPriceStore({ cacheDir: dir });

    expect(sanitizeParquetTicker("nvda")).toBe("NVDA");
    expect(sanitizeParquetTicker("0700.hk")).toBe("0700.HK");
    expect(sanitizeParquetTicker("^gspc")).toBe("^GSPC");
    expect(store.provider).toBe("yahoo");
    expect(store.resolveFilePath("0700.HK")).toBe(path.join(dir, "yahoo", "0700.HK.parquet"));
    expect(store.resolveFilePath("^GSPC")).toBe(path.join(dir, "yahoo", "^GSPC.parquet"));

    for (const bad of [
      "",
      "   ",
      ".",
      "..",
      "../etc/passwd",
      "..\\secret",
      "NVDA/../../x",
      "A\0B",
    ]) {
      expect(() => sanitizeParquetTicker(bad)).toThrow();
      expect(() => store.resolveFilePath(bad)).toThrow();
    }
  });

  it("writes standard Apache Parquet files atomically, merges incrementally, and deduplicates by date", async () => {
    const dir = makeTempDir();
    const store = new ParquetPriceStore({ cacheDir: dir });
    const now = new Date("2026-12-22T18:00:00Z");

    const filePath = await store.upsertPriceHistory(
      "NVDA",
      [
        {
          date: "2026-12-18",
          open: 130,
          high: 135,
          low: 129,
          close: 134,
          adj_close: 134,
          volume: 40_000_000,
        },
        {
          date: "2026-12-21",
          open: 134,
          high: 138,
          low: 133,
          close: 137,
          adj_close: 137,
          volume: 42_000_000,
        },
      ],
      { updatedAt: now, metadata: { currency: "USD", instrumentType: "EQUITY" } },
    );

    expect(filePath).toBe(path.join(dir, "yahoo", "NVDA.parquet"));
    expect(readdirSync(dir)).toEqual(["yahoo"]);
    expect(readdirSync(path.join(dir, "yahoo"))).toEqual(["NVDA.parquet"]);

    // Verify valid Apache Parquet file magic header and footer ("PAR1")
    const rawBytes = readFileSync(filePath as string);
    expect(rawBytes.subarray(0, 4).toString("ascii")).toBe("PAR1");
    expect(rawBytes.subarray(rawBytes.length - 4).toString("ascii")).toBe("PAR1");

    // Incremental merge: earlier bar + overlapping updated bar + newer bar (unsorted)
    await store.upsertPriceHistory(
      "NVDA",
      [
        {
          date: "2026-12-22",
          open: 137,
          high: 140,
          low: 136,
          close: 139,
          adj_close: 139,
          volume: null,
        },
        {
          date: "2026-12-21",
          open: 134,
          high: 138.5,
          low: 133,
          close: 137.5,
          adj_close: 137.5,
          volume: 43_000_000,
        },
        {
          date: "2026-12-17",
          open: 128,
          high: 131,
          low: 127,
          close: 130,
          adj_close: 129.5,
          volume: 38_000_000,
        },
      ],
      { updatedAt: now },
    );

    // No orphan temp files remain
    expect(readdirSync(dir)).toEqual(["yahoo"]);
    expect(readdirSync(path.join(dir, "yahoo"))).toEqual(["NVDA.parquet"]);

    const directRows = await parquetReadObjects({
      file: await asyncBufferFromFile(filePath as string),
    });
    expect(directRows.map((r) => r.date)).toEqual([
      "2026-12-17",
      "2026-12-18",
      "2026-12-21",
      "2026-12-22",
    ]);
    expect(directRows[2]).toMatchObject({ close: 137.5, adj_close: 137.5, volume: 43_000_000 });
    expect(directRows[3]).toMatchObject({ close: 139, volume: null });

    const cached = await store.readPriceHistory("NVDA", "5d", now);
    expect(cached?.rows.map((r) => r.date)).toEqual([
      "2026-12-17",
      "2026-12-18",
      "2026-12-21",
      "2026-12-22",
    ]);

    // Asking for 1y when cache only starts 5d ago misses cleanly
    expect(await store.readPriceHistory("NVDA", "1y", now)).toBeNull();
  });

  it("reads user-provided Parquet files with mixed-case headers, adjclose alias, and BigInt volume", async () => {
    const dir = makeTempDir();
    const userFile = path.join(dir, "SPY.parquet");
    const buffer = parquetWriteBuffer({
      columnData: [
        {
          name: "Date",
          data: ["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"],
          type: "STRING",
        },
        { name: "Open", data: [590, 591, 592, 593], type: "DOUBLE" },
        { name: "High", data: [595, 596, 597, 598], type: "DOUBLE" },
        { name: "Low", data: [589, 590, 591, 592], type: "DOUBLE" },
        { name: "Close", data: [594, 595, 596, 597], type: "DOUBLE" },
        { name: "adjclose", data: [592, 593, 594, 597], type: "DOUBLE" },
        {
          name: "Volume",
          data: [10_000_000n, 11_000_000n, 12_000_000n, 13_000_000n],
          type: "INT64",
        },
      ],
    });
    writeFileSync(userFile, Buffer.from(buffer));
    // Set mtime to Friday Dec 18 21:00 UTC, then query on Sunday Dec 20 18:00 UTC (weekend freshness!)
    const fridayClose = new Date("2026-12-18T21:00:00Z");
    utimesSync(userFile, fridayClose, fridayClose);

    const chartSpy = vi.fn();
    const mockClient: YahooFinanceClient = {
      quote: vi.fn(),
      chart: chartSpy,
    };

    const result = await fetchYahooPriceHistory("SPY", {
      range: "5d",
      interval: "1d",
      client: mockClient,
      parquetCacheDir: dir,
      now: () => new Date("2026-12-20T18:00:00Z"),
    });

    expect(chartSpy).not.toHaveBeenCalled();
    expect(result.dates).toEqual(["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]);
    expect(result.closes).toEqual([594, 595, 596, 597]);
    expect(result.volumes).toEqual([10_000_000, 11_000_000, 12_000_000, 13_000_000]);
    expect(result.adjusted?.closes).toEqual([592, 593, 594, 597]);
  });

  it("populates Parquet cache on miss and returns cached result with 0 network calls until stale", async () => {
    const dir = makeTempDir();
    const start = Date.parse("2026-11-21T15:00:00Z");
    const quotes = Array.from({ length: 31 }, (_, i) => {
      const close = 100 + i;
      return {
        date: new Date(start + i * 86_400_000),
        open: close - 1,
        high: close + 2,
        low: close - 2,
        close,
        adjclose: close * 0.99,
        volume: 1_000_000 + i * 10_000,
      };
    });

    const chartSpy = vi.fn(async (_symbol: string, query: { interval?: string }) => ({
      meta: {
        symbol: "NVDA",
        currency: "USD",
        instrumentType: "EQUITY",
        exchangeTimezoneName: "America/New_York",
        dataGranularity: query.interval ?? "1d",
        regularMarketTime: new Date("2026-12-21T21:00:00Z"),
        currentTradingPeriod: {
          regular: {
            start: new Date("2026-12-21T14:30:00Z"),
            end: new Date("2026-12-21T21:00:00Z"),
          },
        },
      },
      quotes,
    }));
    const client: YahooFinanceClient = { quote: vi.fn(), chart: chartSpy };

    const t0 = new Date("2026-12-21T22:00:00Z");
    const first = await fetchYahooPriceHistory("NVDA", {
      range: "1mo",
      interval: "1d",
      client,
      parquetCacheDir: dir,
      now: () => t0,
    });
    expect(chartSpy).toHaveBeenCalledTimes(1);

    // Within 6 hours on same UTC day -> 0 network calls, exact same dates/closes/adjusted
    const t1 = new Date("2026-12-21T23:59:00Z");
    const second = await fetchYahooPriceHistory("NVDA", {
      range: "1mo",
      interval: "1d",
      client,
      parquetCacheDir: dir,
      now: () => t1,
    });
    expect(chartSpy).toHaveBeenCalledTimes(1);
    expect(second.dates).toEqual(first.dates);
    expect(second.closes).toEqual(first.closes);
    expect(second.adjusted).toEqual(first.adjusted);
    expect(second.marketSymbolKnown).toBe(true);
    expect(second.marketTimeKnown).toBe(true);

    // Next UTC day within 6 hours -> still 0 network calls, window slides to 2026-11-22..
    const t1NextDay = new Date("2026-12-22T01:00:00Z");
    const third = await fetchYahooPriceHistory("NVDA", {
      range: "1mo",
      interval: "1d",
      client,
      parquetCacheDir: dir,
      now: () => t1NextDay,
    });
    expect(chartSpy).toHaveBeenCalledTimes(1);
    expect(third.dates[0]).toBe("2026-11-22");

    const risk = riskOf({
      label: second.ticker,
      dates: second.adjusted?.dates ?? [],
      values: (second.adjusted?.closes ?? []) as number[],
      perYear: second.perYear,
    });
    expect("error" in risk).toBe(false);

    // Non-1d interval bypasses Parquet cache
    await fetchYahooPriceHistory("NVDA", {
      range: "1mo",
      interval: "1wk",
      client,
      parquetCacheDir: dir,
      now: () => t1,
    });
    expect(chartSpy).toHaveBeenCalledTimes(2);

    // After 7 hours (> 6h freshness window on weekday) -> refreshes via network
    const t2 = new Date("2026-12-22T05:00:00Z");
    await fetchYahooPriceHistory("NVDA", {
      range: "1mo",
      interval: "1d",
      client,
      parquetCacheDir: dir,
      now: () => t2,
    });
    expect(chartSpy).toHaveBeenCalledTimes(3);
  });

  it("preserves explicit null cutoffDate on cache hit so unknown-timezone bars stay excluded from adjusted", async () => {
    const dir = makeTempDir("anchor-parquet-null-cutoff-");
    const chartSpy = vi.fn().mockResolvedValue({
      meta: {
        symbol: "UNKNOWNTZ",
        currency: "USD",
        instrumentType: "EQUITY",
        dataGranularity: "1d",
        // No exchangeTimezoneName and no regularMarketTime -> cutoffDate is null
      },
      quotes: [
        {
          date: new Date("2026-12-16T00:00:00Z"),
          open: 10,
          high: 11,
          low: 9,
          close: 10.5,
          adjclose: 10.5,
          volume: 1000,
        },
        {
          date: new Date("2026-12-17T00:00:00Z"),
          open: 10.5,
          high: 12,
          low: 10,
          close: 11.5,
          adjclose: 11.5,
          volume: 1200,
        },
      ],
    });
    const client: YahooFinanceClient = { quote: vi.fn(), chart: chartSpy };
    const now = () => new Date("2026-12-18T12:00:00Z");

    const miss = await fetchYahooPriceHistory("UNKNOWNTZ", {
      range: "5d",
      interval: "1d",
      client,
      parquetCacheDir: dir,
      now,
    });
    const hit = await fetchYahooPriceHistory("UNKNOWNTZ", {
      range: "5d",
      interval: "1d",
      client,
      parquetCacheDir: dir,
      now,
    });

    expect(chartSpy).toHaveBeenCalledTimes(1);
    expect(miss.status).toEqual(["unknown", "unknown"]);
    expect(miss.adjusted?.dates).toEqual([]);
    expect(miss.adjusted?.coverage.excludedDates).toEqual(["2026-12-16", "2026-12-17"]);
    expect(hit.status).toEqual(miss.status);
    expect(hit.adjusted).toEqual(miss.adjusted);
  });

  it("does not treat intraday Friday bar (cutoffClosed: false) as fresh over the weekend", async () => {
    const dir = makeTempDir("anchor-parquet-intraday-weekend-");
    const store = new ParquetPriceStore({ cacheDir: dir });
    const fridayIntraday = new Date("2026-12-18T16:00:00Z");
    await store.upsertPriceHistory(
      "NVDA",
      [
        {
          date: "2026-12-17",
          open: 130,
          high: 132,
          low: 129,
          close: 131,
          adj_close: 131,
          volume: 1_000_000,
        },
        {
          date: "2026-12-18",
          open: 131,
          high: 134,
          low: 130,
          close: 133,
          adj_close: 133,
          volume: 500_000,
        },
      ],
      {
        updatedAt: fridayIntraday,
        metadata: { instrumentType: "EQUITY", cutoffClosed: false },
      },
    );

    const sunday = new Date("2026-12-20T18:00:00Z");
    expect(await store.readPriceHistory("NVDA", "5d", sunday)).toBeNull();
  });

  it("PQ-01: isolates same ticker across providers in separate subdirectories without overwriting", async () => {
    const dir = makeTempDir("anchor-parquet-pq01-");
    const yahooStore = new ParquetPriceStore({ cacheDir: dir, provider: "yahoo" });
    const tencentStore = new ParquetPriceStore({ cacheDir: dir, provider: "tencent" });
    const now = new Date("2026-12-22T18:00:00Z");

    const yahooPath = await yahooStore.upsertPriceHistory(
      "600519.SS",
      [
        {
          date: "2026-12-21",
          open: 1500,
          high: 1520,
          low: 1495,
          close: 1510,
          adj_close: 1510,
          volume: 2_500_000,
        },
      ],
      { updatedAt: now, metadata: { currency: "CNY", instrumentType: "EQUITY" } },
    );

    const tencentPath = await tencentStore.upsertPriceHistory(
      "600519.SS",
      [
        {
          date: "2026-12-21",
          open: 1501,
          high: 1525,
          low: 1498,
          close: 1518,
          adj_close: 2100.5,
          volume: 2_510_000,
        },
      ],
      {
        updatedAt: now,
        metadata: {
          currency: "CNY",
          instrumentType: "EQUITY",
          priceBasis: "provider_close",
          volumeUnit: "shares",
        },
      },
    );

    expect(yahooPath).toBe(path.join(dir, "yahoo", "600519.SS.parquet"));
    expect(tencentPath).toBe(path.join(dir, "tencent", "600519.SS.parquet"));
    expect(readdirSync(dir).sort()).toEqual(["tencent", "yahoo"]);
    expect(readdirSync(path.join(dir, "yahoo"))).toEqual(["600519.SS.parquet"]);
    expect(readdirSync(path.join(dir, "tencent"))).toEqual(["600519.SS.parquet"]);

    const yahooRead = await yahooStore.readPriceHistory("600519.SS", "5d", now);
    const tencentRead = await tencentStore.readPriceHistory("600519.SS", "5d", now);

    expect(yahooRead?.rows[0]?.close).toBe(1510);
    expect(yahooRead?.metadata.provider).toBe("yahoo");
    expect(tencentRead?.rows[0]?.close).toBe(1518);
    expect(tencentRead?.rows[0]?.adj_close).toBe(2100.5);
    expect(tencentRead?.metadata.provider).toBe("tencent");
  });

  it("PQ-02: round-trips provider, priceBasis, and volumeUnit metadata and rejects mismatches", async () => {
    const dir = makeTempDir("anchor-parquet-pq02-");
    const tencentStore = new ParquetPriceStore({ cacheDir: dir, provider: "tencent" });
    const now = new Date("2026-12-22T18:00:00Z");

    await tencentStore.upsertPriceHistory(
      "600519.SS",
      [
        {
          date: "2026-12-21",
          open: 1500,
          high: 1515,
          low: 1495,
          close: 1510,
          adj_close: 2093,
          volume: 2_500_000,
        },
        {
          date: "2026-12-22",
          open: 1510,
          high: 1530,
          low: 1505,
          close: 1522,
          adj_close: 2110,
          volume: 3_000_000,
        },
      ],
      {
        updatedAt: now,
        metadata: {
          provider: "tencent",
          priceBasis: "provider_close",
          volumeUnit: "shares",
          currency: "CNY",
        },
      },
    );

    const readBack = await tencentStore.readPriceHistory("600519.SS", "5d", now);
    expect(readBack?.metadata).toMatchObject({
      provider: "tencent",
      priceBasis: "provider_close",
      volumeUnit: "shares",
      currency: "CNY",
    });

    // Reject writing metadata whose provider disagrees with store provider
    await expect(
      tencentStore.upsertPriceHistory(
        "600519.SS",
        [
          {
            date: "2026-12-22",
            open: 1,
            high: 1,
            low: 1,
            close: 1,
            adj_close: 1,
            volume: 1,
          },
        ],
        { metadata: { provider: "yahoo" } },
      ),
    ).rejects.toThrow(/does not match store provider/);

    // Reading a file whose embedded metadata.provider differs from store.provider is a cache miss
    const spoofedPath = path.join(dir, "yahoo", "SPOOF.parquet");
    const yahooStore = new ParquetPriceStore({ cacheDir: dir, provider: "yahoo" });
    await yahooStore.upsertPriceHistory(
      "SPOOF",
      [
        {
          date: "2026-12-21",
          open: 99,
          high: 100,
          low: 98,
          close: 99.5,
          adj_close: 99.5,
          volume: 900,
        },
        {
          date: "2026-12-22",
          open: 100,
          high: 101,
          low: 99,
          close: 100,
          adj_close: 100,
          volume: 1000,
        },
      ],
      { updatedAt: now },
    );
    // Sanity check: before spoofing, Yahoo reads its own cache cleanly
    expect(await yahooStore.readPriceHistory("SPOOF", "5d", now)).not.toBeNull();
    // Overwrite yahoo/SPOOF.parquet with metadata.provider = "tencent"
    const spoofBuffer = parquetWriteBuffer({
      columnData: [
        { name: "date", data: ["2026-12-21", "2026-12-22"], type: "STRING", nullable: false },
        { name: "open", data: [99, 100], type: "DOUBLE", nullable: true },
        { name: "high", data: [100, 101], type: "DOUBLE", nullable: true },
        { name: "low", data: [98, 99], type: "DOUBLE", nullable: true },
        { name: "close", data: [99.5, 100], type: "DOUBLE", nullable: false },
        { name: "adj_close", data: [99.5, 100], type: "DOUBLE", nullable: true },
        { name: "volume", data: [900, 1000], type: "DOUBLE", nullable: true },
      ],
      kvMetadata: [{ key: "anchor:provider", value: "tencent" }],
    });
    writeFileSync(spoofedPath, Buffer.from(spoofBuffer));
    utimesSync(spoofedPath, now, now);

    expect(await yahooStore.readPriceHistory("SPOOF", "5d", now)).toBeNull();
  });

  it("PQ-03: reads legacy root Yahoo cache read-only and never exposes it to other providers", async () => {
    const dir = makeTempDir("anchor-parquet-pq03-");
    const now = new Date("2026-12-22T18:00:00Z");
    const legacyPath = path.join(dir, "AAPL.parquet");
    const legacyBuffer = parquetWriteBuffer({
      columnData: [
        { name: "date", data: ["2026-12-21", "2026-12-22"], type: "STRING", nullable: false },
        { name: "open", data: [250, 252], type: "DOUBLE", nullable: true },
        { name: "high", data: [254, 255], type: "DOUBLE", nullable: true },
        { name: "low", data: [249, 251], type: "DOUBLE", nullable: true },
        { name: "close", data: [253, 254], type: "DOUBLE", nullable: false },
        { name: "adj_close", data: [253, 254], type: "DOUBLE", nullable: true },
        { name: "volume", data: [50_000_000, 48_000_000], type: "DOUBLE", nullable: true },
      ],
      kvMetadata: [{ key: "anchor:currency", value: "USD" }],
    });
    writeFileSync(legacyPath, Buffer.from(legacyBuffer));
    utimesSync(legacyPath, now, now);
    const originalLegacyBytes = readFileSync(legacyPath);

    const yahooStore = new ParquetPriceStore({ cacheDir: dir, provider: "yahoo" });
    const sinaStore = new ParquetPriceStore({ cacheDir: dir, provider: "sina" });

    // Other provider must NOT read legacy root Yahoo cache
    expect(await sinaStore.readPriceHistory("AAPL", "5d", now)).toBeNull();

    // Yahoo reads legacy root file when <dir>/yahoo/AAPL.parquet does not exist
    const legacyHit = await yahooStore.readPriceHistory("AAPL", "5d", now);
    expect(legacyHit?.filePath).toBe(legacyPath);
    expect(legacyHit?.rows.map((r) => r.close)).toEqual([253, 254]);

    // Upsert writes to <dir>/yahoo/AAPL.parquet and leaves legacy file untouched
    const newPath = await yahooStore.upsertPriceHistory(
      "AAPL",
      [
        {
          date: "2026-12-21",
          open: 250,
          high: 254,
          low: 249,
          close: 253.5,
          adj_close: 253.5,
          volume: 50_000_000,
        },
        {
          date: "2026-12-22",
          open: 252,
          high: 256,
          low: 251,
          close: 255.5,
          adj_close: 255.5,
          volume: 49_000_000,
        },
      ],
      { updatedAt: now },
    );
    expect(newPath).toBe(path.join(dir, "yahoo", "AAPL.parquet"));
    expect(readFileSync(legacyPath).equals(originalLegacyBytes)).toBe(true);

    // Primary path takes precedence over legacy path
    const primaryHit = await yahooStore.readPriceHistory("AAPL", "5d", now);
    expect(primaryHit?.filePath).toBe(newPath);
    expect(primaryHit?.rows.at(-1)?.close).toBe(255.5);
  });

  it("PQ-03b: does not fall back to legacy root cache when primary Yahoo path exists but is empty/corrupt", async () => {
    const dir = makeTempDir("anchor-parquet-pq03b-");
    const now = new Date("2026-12-22T18:00:00Z");
    const legacyPath = path.join(dir, "MSFT.parquet");
    const legacyBuffer = parquetWriteBuffer({
      columnData: [
        { name: "date", data: ["2026-12-21", "2026-12-22"], type: "STRING", nullable: false },
        { name: "open", data: [418, 420], type: "DOUBLE", nullable: true },
        { name: "high", data: [422, 425], type: "DOUBLE", nullable: true },
        { name: "low", data: [416, 418], type: "DOUBLE", nullable: true },
        { name: "close", data: [420, 422], type: "DOUBLE", nullable: false },
        { name: "adj_close", data: [420, 422], type: "DOUBLE", nullable: true },
        { name: "volume", data: [18_000_000, 20_000_000], type: "DOUBLE", nullable: true },
      ],
    });
    writeFileSync(legacyPath, Buffer.from(legacyBuffer));
    utimesSync(legacyPath, now, now);

    const yahooStore = new ParquetPriceStore({ cacheDir: dir, provider: "yahoo" });
    // Sanity check: before creating corrupt primary, legacy root is readable
    expect((await yahooStore.readPriceHistory("MSFT", "5d", now))?.filePath).toBe(legacyPath);

    const primaryPath = yahooStore.resolveFilePath("MSFT");
    mkdirSync(path.dirname(primaryPath), { recursive: true });
    writeFileSync(primaryPath, Buffer.alloc(0));

    expect(await yahooStore.readPriceHistory("MSFT", "5d", now)).toBeNull();
  });

  it("PQ-04: rejects invalid provider names to prevent path traversal", () => {
    const dir = makeTempDir("anchor-parquet-pq04-");
    expect(sanitizeParquetProvider("yahoo")).toBe("yahoo");
    expect(sanitizeParquetProvider("eastmoney")).toBe("eastmoney");
    expect(sanitizeParquetProvider("okx_v5-1")).toBe("okx_v5-1");

    for (const bad of [
      "",
      "   ",
      ".",
      "..",
      "../evil",
      "..\\evil",
      "a/b",
      "a\\b",
      "a\0b",
      "a b",
      "Yahoo",
      "a".repeat(33),
    ]) {
      expect(() => sanitizeParquetProvider(bad)).toThrow();
      expect(() => new ParquetPriceStore({ cacheDir: dir, provider: bad })).toThrow();
      expect(() => new ParquetPriceStore({ cacheDir: null, provider: bad })).toThrow();
    }
  });
});

describe("AnchorMcpHttpServer session dedup & normal equity gap suppression", () => {
  it("deduplicates identical session tool calls within 5 minutes and suppresses false data_gap for normal equities", async () => {
    const dir = makeTempDir("anchor-mcp-dedup-");
    const repository = new AnchorRepository(path.join(dir, "anchor.sqlite"));
    const sessionId = repository.createSession({ title: "NVDA", preferredAgent: "codex" }).id;
    const otherSessionId = repository.createSession({ title: "Other", preferredAgent: "codex" }).id;

    let currentTimeIso = "2026-12-22T15:00:00.000Z";
    const dataSourceErrors: unknown[] = [];

    const yahooPriceHistorySpy = vi.fn(async (ticker: string) => ({
      ticker: ticker.toUpperCase(),
      range: "1y",
      interval: "1d",
      currency: "USD",
      dates: ["2026-12-18", "2026-12-21"],
      closes: [134, 137],
      opens: [130, 134],
      highs: [135, 138],
      lows: [129, 133],
      volumes: [40_000_000, 42_000_000],
      perYear: 252,
      priceBasis: "provider_close",
      exchangeTimezone: "America/New_York",
      marketDate: "2026-12-21",
      instrumentType: "EQUITY",
      status: ["final", "provisional"],
      marketTimeKnown: true,
      marketSymbolKnown: true,
      asOf: "2026-12-21T21:00:00.000Z",
      sourceUrl: `https://finance.yahoo.com/quote/${ticker.toUpperCase()}/history`,
    }));

    let failNextQuote = false;
    const yahooQuoteSpy = vi.fn(async (ticker: string) => {
      if (failNextQuote) {
        failNextQuote = false;
        throw new DataSourceError({
          source: "yahoo",
          status: 503,
          message: "Temporary upstream failure",
          guidance: "Retry shortly.",
        });
      }
      return {
        ticker: ticker.toUpperCase(),
        shortName: `${ticker} Corp`,
        longName: `${ticker} Corporation`,
        price: 137.5,
        currency: "USD",
        changePercent: 2.6,
        marketCap: 3_300_000_000_000,
        marketTimeKnown: true,
        marketSymbolKnown: true,
        asOf: "2026-12-21T21:00:00.000Z",
        sourceUrl: `https://finance.yahoo.com/quote/${ticker.toUpperCase()}`,
      };
    });

    const summarySpy = vi.fn(async (ticker: string, query: { modules: string[] }) => {
      if (query.modules.includes("earningsTrend")) {
        return makeEquityEstimatesFixture(ticker);
      }
      return makeEquityProfileFixture(ticker);
    });

    const passthroughCallSpy = vi.fn(async () => ({
      content: [{ type: "text", text: JSON.stringify({ ticker: "NVDA", revenue: 118e9 }) }],
    }));

    const passthroughProxy = new PassthroughMcpProxy({
      repository,
      client: {
        listTools: async () => ({
          tools: [
            {
              name: "financial_report_latest",
              description: "Latest report",
              inputSchema: { type: "object", properties: { symbol: { type: "string" } } },
            },
          ],
        }),
        callTool: passthroughCallSpy,
        close: async () => undefined,
      },
      now: () => currentTimeIso,
    });

    const server = new AnchorMcpHttpServer({
      repository,
      now: () => currentTimeIso,
      providers: {
        yahooPriceHistory: yahooPriceHistorySpy,
        yahooQuote: yahooQuoteSpy,
      },
      yahooSummaryOptions: {
        now: () => new Date(currentTimeIso),
        client: { quoteSummary: summarySpy },
      },
      passthroughProxy,
      onDataSourceError: (event) => dataSourceErrors.push(event),
    });

    await server.listen();
    const run1 = server.registerRun(sessionId);
    const run2 = server.registerRun(sessionId);
    const foreignRun = server.registerRun(otherSessionId);

    let rpcId = 0;
    const callTool = async (name: string, args: object, runId = run1) => {
      const response = await fetch(server.getEndpointUrl(runId), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: ++rpcId,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      const json = (await response.json()) as {
        result: { content: { text: string }[]; isError?: boolean };
      };
      const text = json.result.content[0]?.text ?? "{}";
      expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(MAX_MCP_PREVIEW_BYTES);
      return { isError: json.result.isError === true, ...JSON.parse(text) };
    };

    try {
      // 1. Concurrent + repeated yahoo_price_history calls across runs in same session -> 1 provider call
      const [h1, h2, h3] = await Promise.all([
        callTool("yahoo_price_history", { ticker: "NVDA", range: "1y" }, run1),
        callTool("yahoo_price_history", { range: "1y", ticker: "NVDA" }, run2),
        callTool("yahoo_price_history", { ticker: "NVDA", range: "1y" }, run1),
      ]);
      expect(yahooPriceHistorySpy).toHaveBeenCalledTimes(1);
      expect(h1.evidenceId).toBe(h2.evidenceId);
      expect(h1.evidenceId).toBe(h3.evidenceId);

      // Different session does not reuse sessionId cache
      const hForeign = await callTool(
        "yahoo_price_history",
        { ticker: "NVDA", range: "1y" },
        foreignRun,
      );
      expect(yahooPriceHistorySpy).toHaveBeenCalledTimes(2);
      expect(hForeign.evidenceId).not.toBe(h1.evidenceId);

      // 2. Repeated yahoo_quote & longport_financial_report_latest deduplicate
      const q1 = await callTool("yahoo_quote", { ticker: "NVDA" }, run1);
      const q2 = await callTool("yahoo_quote", { ticker: "NVDA" }, run2);
      expect(yahooQuoteSpy).toHaveBeenCalledTimes(1);
      expect(q1.evidenceId).toBe(q2.evidenceId);

      const lp1 = await callTool("longport_financial_report_latest", { symbol: "NVDA.US" }, run1);
      const lp2 = await callTool("longport_financial_report_latest", { symbol: "NVDA.US" }, run2);
      expect(passthroughCallSpy).toHaveBeenCalledTimes(1);
      expect(lp1.evidenceId).toBe(lp2.evidenceId);

      // 3. Normal equity yahoo_profile & yahoo_estimates -> NO data_gap, NO coverageGapId, NO onDataSourceError
      const p1 = await callTool("yahoo_profile", { ticker: "NVDA" }, run1);
      const p2 = await callTool("yahoo_profile", { ticker: "NVDA" }, run2);
      expect(p1.isError).toBe(false);
      expect(p1.coverageGapId).toBeUndefined();
      expect(p1.evidenceId).toBe(p2.evidenceId);
      expect(p1.data.coverage.missing).toEqual([
        "financialData.reportingPeriod",
        "defaultKeyStatistics.currency",
      ]);

      const e1 = await callTool("yahoo_estimates", { ticker: "NVDA" }, run1);
      const e2 = await callTool("yahoo_estimates", { ticker: "NVDA" }, run2);
      expect(e1.isError).toBe(false);
      expect(e1.coverageGapId).toBeUndefined();
      expect(e1.evidenceId).toBe(e2.evidenceId);
      expect(summarySpy).toHaveBeenCalledTimes(2); // 1 for profile, 1 for estimates

      // Verify zero data_gap records were created for NVDA in sessionId
      const records = repository.listEvidence(sessionId);
      expect(records.filter((r) => r.kind === "data_gap")).toHaveLength(0);
      expect(dataSourceErrors).toHaveLength(0);

      // 4. Failed call is NOT cached; subsequent identical call re-invokes provider and succeeds
      failNextQuote = true;
      const failedQuote = await callTool("yahoo_quote", { ticker: "MSFT" }, run1);
      expect(failedQuote.isError).toBe(true);
      expect(failedQuote.kind).toBe("data_gap");
      const recoveredQuote = await callTool("yahoo_quote", { ticker: "MSFT" }, run1);
      expect(recoveredQuote.isError).toBe(false);
      expect(recoveredQuote.kind).toBe("data");
      expect(yahooQuoteSpy).toHaveBeenCalledTimes(3); // 1 for NVDA + 2 for MSFT (fail then succeed)

      // 5. After 5-minute TTL expires, tool executes fresh
      currentTimeIso = "2026-12-22T15:06:00.000Z";
      await callTool("yahoo_quote", { ticker: "NVDA" }, run1);
      expect(yahooQuoteSpy).toHaveBeenCalledTimes(4);

      // Direct unit check on fetchYahooSummary for normal equity NVDA
      const directProfile = await fetchYahooSummary("NVDA", "profile", {
        now: () => new Date(currentTimeIso),
        client: { quoteSummary: summarySpy },
      });
      expect(directProfile.coverage.missing).toEqual([
        "financialData.reportingPeriod",
        "defaultKeyStatistics.currency",
      ]);
    } finally {
      await server.close();
      repository.close();
    }
  });
});

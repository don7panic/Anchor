import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { datasourceConfigSchema, marketQuoteResponseSchema } from "@anchor/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type AnchorBridgeInstance, startAnchorBridge } from "../src/index.js";
import * as cnHkProviders from "../src/mcp/providers/cn-hk-providers.js";
import * as cryptoRest from "../src/mcp/providers/crypto-rest.js";
import { FREE_MARKET_SOURCE_DESCRIPTORS } from "../src/mcp/providers/market-router.js";
import * as yahoo from "../src/mcp/providers/yahoo.js";
import { MARKET_TIMEOUT_MS, withMarketDeadline } from "../src/server/market-view.js";

let bridge: AnchorBridgeInstance | undefined;
let directory: string | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await bridge?.close();
  bridge = undefined;
  if (directory) rmSync(directory, { recursive: true, force: true });
});

async function start() {
  directory = mkdtempSync(path.join(tmpdir(), "anchor-market-"));
  bridge = await startAnchorBridge({
    port: 0,
    dbPath: ":memory:",
    credentialsPath: path.join(directory, "credentials.json"),
  });
  const base = bridge.baseUrl;
  const response = await fetch(`${base}/auth/session`, {
    method: "POST",
    headers: { Origin: base },
  });
  const cookie = response.headers.get("set-cookie")?.split(";")[0] ?? "";
  return {
    base,
    cookie,
    get: (route: string, headers: Record<string, string> = {}) =>
      fetch(base + route, { headers: { Cookie: cookie, ...headers } }),
  };
}

const quote: yahoo.YahooQuoteResult = {
  ticker: "AAPL",
  shortName: "Apple Inc.",
  longName: null,
  price: 123.45,
  currency: "USD",
  changePercent: -1.25,
  marketCap: null,
  marketSymbolKnown: true,
  marketTimeKnown: true,
  asOf: "2026-12-18T21:00:00.000Z",
  sourceUrl: "https://finance.yahoo.com/quote/AAPL",
};

describe("read-only market API", () => {
  it("protects both routes and rejects invalid inputs before querying upstream", async () => {
    const search = vi.spyOn(yahoo, "searchYahooSymbols");
    const emSearch = vi.spyOn(cnHkProviders, "searchEastmoneySymbols");
    const fetchQuote = vi.spyOn(yahoo, "fetchYahooQuote");
    const { base, cookie, get } = await start();
    for (const route of ["/api/market/search?q=AAPL", "/api/market/quote?symbol=AAPL"]) {
      const unauthorized = await fetch(base + route);
      expect(unauthorized.status).toBe(401);
      expect(unauthorized.headers.get("x-anchor-auth")).toBe("session-required");
      expect((await get(route, { Origin: "https://evil.example" })).status).toBe(403);
      const invalidHostStatus = await new Promise<number | undefined>((resolve, reject) => {
        http
          .get(base + route, { headers: { Host: "evil.example", Cookie: cookie } }, (response) => {
            response.resume();
            resolve(response.statusCode);
          })
          .on("error", reject);
      });
      expect(invalidHostStatus).toBe(403);
      expect(
        (await fetch(base + route, { method: "POST", headers: { Origin: base, Cookie: cookie } }))
          .status,
      ).toBe(405);
    }
    for (const route of [
      "/api/market/quote?symbol=../AAPL",
      "/api/market/quote?symbol=AAPL&symbol=MSFT",
      "/api/market/search?q=",
      "/api/market/search?q=%3Cscript%3E",
      `/api/market/search?q=${"a".repeat(81)}`,
      "/api/market/search?q=AAPL&extra=1",
    ]) {
      expect((await get(route)).status).toBe(400);
    }
    expect(search).not.toHaveBeenCalled();
    expect(emSearch).not.toHaveBeenCalled();
    expect(fetchQuote).not.toHaveBeenCalled();
  });

  it("projects only bounded public instrument fields and verified quote data", async () => {
    const search = vi.spyOn(yahoo, "searchYahooSymbols").mockResolvedValue([
      {
        isYahooFinance: true,
        symbol: "AAPL",
        shortname: "Apple Inc.",
        exchDisp: "NASDAQ",
        secret: "private",
      },
      { isYahooFinance: true, symbol: "AAPL", shortname: "Duplicate" },
      { isYahooFinance: true, symbol: "MSFT", shortname: "<script>bad</script>" },
      { isYahooFinance: false, symbol: "OTHER" },
      { isYahooFinance: true, symbol: "bad/url" },
    ]);
    const emSearch = vi.spyOn(cnHkProviders, "searchEastmoneySymbols").mockResolvedValue([]);
    const fetchQuote = vi.spyOn(yahoo, "fetchYahooQuote").mockResolvedValue(quote);
    const { get } = await start();
    const response = await get("/api/market/search?q=Apple");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      results: [
        { symbol: "AAPL", name: "Apple Inc.", exchange: "NASDAQ", provider: "yahoo" },
        { symbol: "MSFT", provider: "yahoo" },
      ],
    });
    expect(search).toHaveBeenCalledWith("Apple", expect.any(AbortSignal), undefined, true);
    expect(await (await get("/api/market/quote?symbol=AAPL")).json()).toEqual({
      symbol: "AAPL",
      quote: {
        symbol: "AAPL",
        name: "Apple Inc.",
        price: 123.45,
        currency: "USD",
        changePercent: -1.25,
        asOf: quote.asOf,
        provider: "yahoo",
      },
    });
    for (const bad of [
      { ticker: "MSFT" },
      { marketTimeKnown: false },
      { marketSymbolKnown: false },
      { currency: null },
      { price: Number.NaN },
    ]) {
      fetchQuote.mockResolvedValueOnce({ ...quote, ...bad });
      expect(await (await get("/api/market/quote?symbol=AAPL")).json()).toEqual({
        symbol: "AAPL",
        quote: null,
      });
    }
    search.mockResolvedValueOnce([]);
    emSearch.mockResolvedValueOnce([]);
    expect(await (await get("/api/market/search?q=Nothing")).json()).toEqual({ results: [] });
    expect(await (await get("/api/market/search?q=%E8%8B%B1%E4%BC%9F%E8%BE%BE")).json()).toEqual({
      results: [{ symbol: "NVDA", name: "NVIDIA Corporation", exchange: "NASDAQ" }],
    });
    expect(await (await get("/api/market/search?q=%E8%85%BE%E8%AE%AF")).json()).toEqual({
      results: [{ symbol: "0700.HK", name: "Tencent Holdings", exchange: "HKEX" }],
    });
    fetchQuote.mockRejectedValueOnce(new Error("SECRET_UPSTREAM_PAYLOAD"));
    const failed = await get("/api/market/quote?symbol=AAPL");
    expect(failed.status).toBe(502);
    expect(await failed.text()).not.toContain("SECRET_UPSTREAM_PAYLOAD");
    expect(bridge?.repository.listSessions()).toEqual([]);
  });

  it("EV-07: routes BTC-USD to OKX (USDT) and 600519.SH to Tencent (CNY) with strict symbol identity", async () => {
    const okxSpy = vi.spyOn(cryptoRest, "fetchOkxQuote").mockResolvedValue({
      ticker: "BTC-USD",
      upstreamSymbol: "BTC-USDT",
      provider: "okx",
      shortName: "BTC-USDT",
      longName: null,
      price: 95_123.5,
      currency: "USDT",
      changePercent: 2.35,
      marketCap: null,
      marketSymbolKnown: true,
      marketTimeKnown: true,
      asOf: "2026-12-29T12:00:00.000Z",
      sourceUrl: "https://www.okx.com/trade-spot/btc-usdt",
    });
    const tencentSpy = vi.spyOn(cnHkProviders, "fetchTencentQuote").mockResolvedValue({
      ticker: "600519.SS",
      upstreamSymbol: "sh600519",
      provider: "tencent",
      shortName: "贵州茅台",
      longName: null,
      price: 1520.5,
      currency: "CNY",
      changePercent: 1.12,
      marketCap: null,
      marketSymbolKnown: true,
      marketTimeKnown: true,
      asOf: "2026-12-29T07:00:00.000Z",
      sourceUrl: "https://gu.qq.com/sh600519",
    });

    const { get } = await start();

    const btcRes = await get("/api/market/quote?symbol=BTC-USD");
    expect(btcRes.status).toBe(200);
    const btcJson = marketQuoteResponseSchema.parse(await btcRes.json());
    expect(btcJson).toEqual({
      symbol: "BTC-USD",
      quote: {
        symbol: "BTC-USD",
        name: "BTC-USDT",
        price: 95_123.5,
        currency: "USDT",
        changePercent: 2.35,
        asOf: "2026-12-29T12:00:00.000Z",
        provider: "okx",
      },
    });
    expect(okxSpy).toHaveBeenCalledWith(
      "BTC-USD",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    const cnRes = await get("/api/market/quote?symbol=600519.SH");
    expect(cnRes.status).toBe(200);
    const cnJson = marketQuoteResponseSchema.parse(await cnRes.json());
    expect(cnJson).toEqual({
      symbol: "600519.SH",
      quote: {
        symbol: "600519.SH",
        name: "贵州茅台",
        price: 1520.5,
        currency: "CNY",
        changePercent: 1.12,
        asOf: "2026-12-29T07:00:00.000Z",
        provider: "tencent",
      },
    });
    expect(tencentSpy).toHaveBeenCalledWith(
      "600519.SS",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("routes 6-digit code and non-alias Chinese searches to Eastmoney with Yahoo fallback", async () => {
    const emSearch = vi
      .spyOn(cnHkProviders, "searchEastmoneySymbols")
      .mockResolvedValueOnce([{ symbol: "600519.SS", name: "贵州茅台", exchange: "SSE" }])
      .mockRejectedValueOnce(new Error("eastmoney 429"));
    const yahooSearch = vi.spyOn(yahoo, "searchYahooSymbols").mockResolvedValueOnce([
      {
        isYahooFinance: true,
        symbol: "600519.SS",
        shortname: "Kweichow Moutai",
        exchDisp: "Shanghai",
      },
    ]);

    const { get } = await start();

    const first = await get("/api/market/search?q=600519");
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({
      results: [{ symbol: "600519.SS", name: "贵州茅台", exchange: "SSE", provider: "eastmoney" }],
    });
    expect(emSearch).toHaveBeenCalledWith(
      "600519",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    const fallback = await get("/api/market/search?q=%E8%8C%85%E5%8F%B0");
    expect(fallback.status).toBe(200);
    expect(await fallback.json()).toEqual({
      results: [
        { symbol: "600519.SS", name: "Kweichow Moutai", exchange: "Shanghai", provider: "yahoo" },
      ],
    });
    expect(yahooSearch).toHaveBeenCalledWith("茅台", expect.any(AbortSignal), undefined, true);
  });

  it("exposes read-only freeMarketSources descriptors in GET /api/datasources with zero secrets", async () => {
    const { get } = await start();
    const res = await get("/api/datasources");
    expect(res.status).toBe(200);
    const body = datasourceConfigSchema.parse(await res.json());
    expect(body.freeMarketSources).toEqual([...FREE_MARKET_SOURCE_DESCRIPTORS]);
    expect(body.freeMarketSources?.map((s) => s.id)).toEqual([
      "tencent",
      "eastmoney",
      "sina",
      "okx",
      "binance",
    ]);
  });

  it("enforces a deadline and aborts the upstream request", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const pending = withMarketDeadline((value) => {
      signal = value;
      return new Promise(() => {});
    });
    const assertion = expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(MARKET_TIMEOUT_MS);
    await assertion;
    expect(signal?.aborted).toBe(true);
  });
});

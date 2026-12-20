import { afterEach, expect, it, vi } from "vitest";
import { fetchYahooQuote } from "../src/mcp/providers/yahoo.js";

// Exercise the installed library's real crumb acquisition, with HTTP fixtures only.
it("isolates cancelling the first market crumb from research and another market request", async () => {
  const market = new AbortController();
  const other = new AbortController();
  const firstMarketRequest = Promise.withResolvers<void>();
  const researchRequest = Promise.withResolvers<void>();
  const releaseResearch = Promise.withResolvers<void>();
  let researchAuthCount = 0;
  let otherAuthCount = 0;
  const rawQuote = {
    language: "en-US",
    region: "US",
    quoteType: "EQUITY",
    triggerable: true,
    marketState: "CLOSED",
    tradeable: true,
    exchange: "NMS",
    exchangeTimezoneName: "America/New_York",
    exchangeTimezoneShortName: "EST",
    gmtOffSetMilliseconds: -18000000,
    market: "us_market",
    esgPopulated: false,
    sourceInterval: 15,
    exchangeDataDelayedBy: 0,
    fullExchangeName: "NasdaqGS",
    shortName: "Apple Inc.",
    currency: "USD",
    regularMarketPrice: 123.45,
    regularMarketTime: 1797627600,
    regularMarketChangePercent: -1.25,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const identity = init?.signal === other.signal ? "other" : "research";
      if (url.hostname === "finance.yahoo.com") {
        if (init?.signal === market.signal) {
          firstMarketRequest.resolve();
          await new Promise<never>((_, reject) => {
            market.signal.addEventListener("abort", () => reject(market.signal.reason), {
              once: true,
            });
          });
        }
        if (identity === "other") otherAuthCount += 1;
        else {
          researchAuthCount += 1;
          researchRequest.resolve();
          await releaseResearch.promise;
        }
        return new Response("ok", {
          headers: { "Set-Cookie": `A1=${identity}; Domain=.yahoo.com; Path=/; Max-Age=600` },
        });
      }
      if (url.pathname === "/v1/test/getcrumb") {
        expect(new Headers(init?.headers).get("cookie")).toContain(`A1=${identity}`);
        return new Response(`crumb-${identity}`);
      }
      if (url.pathname === "/v7/finance/quote") {
        expect(url.searchParams.get("crumb")).toBe(`crumb-${identity}`);
        return Response.json({
          quoteResponse: {
            result: [{ ...rawQuote, symbol: url.searchParams.get("symbols") }],
            error: null,
          },
        });
      }
      throw new Error(`Unexpected Yahoo fixture URL: ${url.pathname}`);
    }),
  );
  const cancelled = fetchYahooQuote("AAPL", { signal: market.signal });
  const cancellation = expect(cancelled).rejects.toMatchObject({ source: "yahoo" });
  await firstMarketRequest.promise;
  const research = fetchYahooQuote("AAPL");
  const concurrent = fetchYahooQuote("MSFT", { signal: other.signal });
  // Research must start its own authentication while the first market request is blocked.
  await researchRequest.promise;
  market.abort();
  releaseResearch.resolve();
  await cancellation;
  await expect(research).resolves.toMatchObject({ ticker: "AAPL", price: 123.45 });
  await expect(concurrent).resolves.toMatchObject({ ticker: "MSFT", price: 123.45 });
  expect(researchAuthCount).toBe(1);
  expect(otherAuthCount).toBe(1);
});

afterEach(() => vi.unstubAllGlobals());

import { describe, expect, it } from "vitest";
import {
  type PredictionMarketSearchOptions,
  fetchPolymarketPredictionMarkets,
} from "../src/mcp/providers/polymarket.js";
import type { DataSourceError } from "../src/mcp/providers/sec-edgar.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function fixtureOptions(body: unknown): PredictionMarketSearchOptions {
  return {
    query: "election",
    fetchImpl: async () => jsonResponse(body),
    now: () => new Date("2026-12-21T12:00:00.000Z"),
  };
}

describe("providers/polymarket", () => {
  it("parses open markets and reports bounded coverage", async () => {
    const result = await fetchPolymarketPredictionMarkets(
      fixtureOptions({
        events: [
          {
            title: "Election",
            slug: "election",
            endDate: "2027-01-01T00:00:00.000Z",
            markets: [
              {
                id: "market-1",
                slug: "winner",
                question: "Who will win?",
                endDate: "2027-01-01T00:00:00.000Z",
                outcomes: '["Yes", "No"]',
                outcomePrices: '["0.6", "0.4"]',
              },
            ],
          },
        ],
        pagination: { hasMore: true },
      }),
    );

    expect(result).toMatchObject({
      query: "election",
      observedAt: "2026-12-21T12:00:00.000Z",
      markets: [
        {
          id: "market-1",
          title: "Election",
          question: "Who will win?",
          outcomes: [
            { outcome: "Yes", price: 0.6, probability: 0.6 },
            { outcome: "No", price: 0.4, probability: 0.4 },
          ],
        },
      ],
      coverage: {
        requested: 10,
        returned: 1,
        dropped: 0,
        page: { offset: 0, limit: 10, returned: 1, nextOffset: 10, hasMore: true },
      },
    });
    expect(result.sourceUrl).toContain("gamma-api.polymarket.com/public-search");
    expect(result.publicLinks).toEqual([
      "https://polymarket.com/event/election",
      "https://polymarket.com/event/election/winner",
    ]);
  });

  it("turns an empty fixture response into a data-source error", async () => {
    await expect(fetchPolymarketPredictionMarkets(fixtureOptions({ events: [] }))).rejects.toEqual(
      expect.objectContaining({
        name: "DataSourceError",
        source: "polymarket",
        message: "Polymarket returned an empty search response.",
      } satisfies Partial<DataSourceError>),
    );
  });

  it("evaluates market expiry strictly against the injected now clock", async () => {
    const marketFixture = (endDate: string) => ({
      events: [
        {
          title: "Election",
          slug: "election",
          endDate,
          markets: [
            {
              id: "market-1",
              slug: "winner",
              question: "Who will win?",
              endDate,
              outcomes: '["Yes", "No"]',
              outcomePrices: '["0.6", "0.4"]',
            },
          ],
        },
      ],
    });

    const openWithPastClock = await fetchPolymarketPredictionMarkets({
      query: "election",
      fetchImpl: async () => jsonResponse(marketFixture("2020-01-01T00:00:00.000Z")),
      now: () => new Date("2019-12-31T23:59:59.000Z"),
    });
    expect(openWithPastClock.observedAt).toBe("2019-12-31T23:59:59.000Z");
    expect(openWithPastClock.markets).toHaveLength(1);

    await expect(
      fetchPolymarketPredictionMarkets({
        query: "election",
        fetchImpl: async () => jsonResponse(marketFixture("2099-01-01T00:00:00.000Z")),
        now: () => new Date("2099-01-01T00:00:00.000Z"),
      }),
    ).rejects.toEqual(
      expect.objectContaining({
        name: "DataSourceError",
        source: "polymarket",
        message: "Polymarket returned no readable open markets.",
      } satisfies Partial<DataSourceError>),
    );
  });
});

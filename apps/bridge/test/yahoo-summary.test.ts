import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { AnchorRepository } from "../src/db/repository.js";
import { fetchYahooSummary } from "../src/mcp/providers/yahoo-summary.js";
import { AnchorMcpHttpServer, MAX_MCP_PREVIEW_BYTES } from "../src/mcp/server.js";
import { evidenceView, reportView } from "../src/server/evidence-view.js";

const now = () => new Date("2026-12-21T20:00:00Z");
const fixture = (ticker: string) => ({
  price: {
    symbol: ticker,
    quoteType: ticker === "SPY" ? "ETF" : "EQUITY",
    currency: ticker === "0700.HK" ? "HKD" : "USD",
    regularMarketTime: new Date("2026-12-21T19:00:00Z"),
    shortName: "Private-text fixture",
    marketCap: 1234,
  },
  assetProfile: {
    industry: "Software",
    longBusinessSummary: "中文".repeat(1600),
    token: "fixture-secret",
    fullTimeEmployees: 1000,
  },
  summaryProfile: { longBusinessSummary: "a".repeat(5000) },
  summaryDetail: { trailingPE: 24.1, dividendYield: 0.005, currency: "HKD" },
  defaultKeyStatistics: {
    enterpriseValue: 456,
    lastFiscalYearEnd: new Date("2026-06-30"),
    sharesOutstanding: -10,
  },
  financialData: {
    financialCurrency: "CNY",
    totalRevenue: 1000,
    targetLowPrice: 10,
    targetHighPrice: 20,
    targetMeanPrice: 30,
    numberOfAnalystOpinions: 4,
    recommendationMean: 2.1,
  },
  earningsTrend: {
    defaultMethodology: "gaap",
    trend: [
      {
        period: "0q",
        endDate: new Date("2026-12-31"),
        earningsEstimate: {
          avg: -0.25,
          low: -0.5,
          high: 0,
          numberOfAnalysts: 4,
          earningsCurrency: "CNY",
          growth: 0.12,
        },
        revenueEstimate: {
          avg: 100,
          low: 90,
          high: 120,
          revenueCurrency: "HKD",
          numberOfAnalysts: 3,
        },
        epsRevisions: { upLast7days: 0, downLast7Days: -2 },
        epsTrend: { current: -0.25, epsTrendCurrency: "CNY" },
      },
      { period: "+1q", endDate: "bad", earningsEstimate: { avg: 1 } },
      { period: "0y", endDate: "2027-06-30", revenueEstimate: { avg: Number.POSITIVE_INFINITY } },
    ],
  },
  earningsHistory: {
    defaultMethodology: "nongaap",
    history: [
      {
        period: "-1q",
        quarter: new Date("2026-09-30"),
        epsActual: 0,
        epsEstimate: -0.2,
        currency: "CNY",
        surprisePercent: 0.1,
      },
    ],
  },
  recommendationTrend: {
    trend: [
      { period: "0m", strongBuy: 0, buy: 2, hold: 3, sell: 0, strongSell: 0 },
      { period: "-1m", buy: 1.5 },
    ],
  },
  calendarEvents: {
    earnings: {
      earningsDate: [new Date("2027-01-28")],
      isEarningsDateEstimate: true,
      earningsAverage: 0.25,
    },
  },
  unexpected: "fixture-secret",
});

it("records bounded quoteSummary data, partial gaps and failure through real run-scoped HTTP and SQLite", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "anchor-yahoo-summary-"));
  const repository = new AnchorRepository(path.join(directory, "anchor.sqlite"));
  const sessionId = repository.createSession({ title: "HK", preferredAgent: "agy" }).id;
  const foreignId = repository.createSession({ title: "Other", preferredAgent: "agy" }).id;
  const queries: string[][] = [];
  const server = new AnchorMcpHttpServer({
    repository,
    yahooSummaryOptions: {
      now,
      client: {
        quoteSummary: async (ticker, query) => {
          queries.push(query.modules);
          if (ticker === "RATE")
            throw Object.assign(new Error("secret crumb fixture-secret"), { code: 429 });
          if (ticker === "BAD") return { price: { symbol: "OTHER" } };
          if (ticker === "MALFORMED") return [1, 2, 3];
          if (ticker === "EMPTY") return {};
          if (ticker === "SPY" || ticker === "NOANALYST")
            return {
              price: {
                symbol: ticker,
                quoteType: ticker === "SPY" ? "ETF" : "EQUITY",
                currency: "USD",
              },
              summaryDetail: { currency: "USD", navPrice: 450 },
              recommendationTrend: {
                trend: [{ period: "0m", strongBuy: 0, buy: 0, hold: 0, sell: 0, strongSell: 0 }],
              },
              earningsTrend: {
                trend: [
                  {
                    period: "0q",
                    endDate: "2026-12-31",
                    earningsEstimate: { avg: 0, numberOfAnalysts: 0, yearAgoEps: 2 },
                  },
                ],
              },
              financialData: { numberOfAnalystOpinions: 0, targetMeanPrice: 0 },
            };
          return fixture(ticker);
        },
      },
    },
  });
  await server.listen();
  const run = server.registerRun(sessionId);
  const foreign = server.registerRun(foreignId);
  let id = 0;
  const rpc = async (method: string, params: object, runId = run) => {
    const response = await fetch(server.getEndpointUrl(runId), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
    });
    expect(response.status).toBe(200);
    return (await response.json()).result;
  };
  const call = async (name: string, args: object, runId = run) => {
    const result = await rpc("tools/call", { name, arguments: args }, runId);
    const body = result.content[0].text as string;
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(MAX_MCP_PREVIEW_BYTES);
    return { isError: result.isError === true, ...JSON.parse(body) };
  };
  try {
    const list = await rpc("tools/list", {});
    expect(list.tools.map((t: { name: string }) => t.name)).toEqual(
      expect.arrayContaining([
        "yahoo_profile",
        "yahoo_estimates",
        "yahoo_quote",
        "yahoo_price_history",
      ]),
    );
    const profile = await call("yahoo_profile", { ticker: "0700.hk" });
    expect(profile.isError).toBe(false);
    expect(profile.truncated).toBe(true);
    expect(profile.coverageGapId).toMatch(/^ev_/);
    expect(queries[0]).toEqual([
      "price",
      "assetProfile",
      "summaryProfile",
      "summaryDetail",
      "defaultKeyStatistics",
      "financialData",
    ]);
    const storedProfile = repository.getEvidence(sessionId, profile.evidenceId);
    if (!storedProfile) throw new Error("Missing profile");
    expect(storedProfile.rawPayload).toMatchObject({
      ticker: "0700.HK",
      quoteCurrency: "HKD",
      observedAt: null,
      collectedAt: now().toISOString(),
      modules: {
        assetProfile: {
          fullTimeEmployees: 1000,
          longBusinessSummary: fixture("0700.HK").assetProfile.longBusinessSummary,
        },
        summaryDetail: { trailingPE: 24.1 },
        financialData: { financialCurrency: "CNY", totalRevenue: 1000 },
      },
    });
    expect(JSON.stringify(storedProfile)).not.toContain("fixture-secret");
    expect(
      (
        await call("get_evidence", {
          evidenceId: profile.evidenceId,
          path: "modules.assetProfile.longBusinessSummary",
        })
      ).data,
    ).toBe(fixture("0700.HK").assetProfile.longBusinessSummary);
    expect((await call("get_evidence", { evidenceId: profile.evidenceId }, foreign)).isError).toBe(
      true,
    );
    const gap = repository.getEvidence(sessionId, profile.coverageGapId);
    expect(gap).toMatchObject({
      kind: "data_gap",
      rawPayload: {
        partial: true,
        arguments: { missing: expect.arrayContaining(["defaultKeyStatistics.sharesOutstanding"]) },
      },
    });
    const estimate = await call("yahoo_estimates", { ticker: "0700.HK" });
    expect(estimate.isError).toBe(false);
    expect(queries[1]).toEqual([
      "price",
      "financialData",
      "earningsTrend",
      "recommendationTrend",
      "earningsHistory",
      "calendarEvents",
    ]);
    const stored = repository.getEvidence(sessionId, estimate.evidenceId);
    if (!stored) throw new Error("Missing estimates");
    const forecast = await call("get_evidence", {
      evidenceId: estimate.evidenceId,
      path: "modules.earningsTrend.trend[0]",
    });
    expect(forecast.data).toMatchObject({
      period: "0q",
      endDate: "2026-12-31T00:00:00.000Z",
      earningsEstimate: { avg: -0.25, earningsCurrency: "CNY", numberOfAnalysts: 4 },
      revenueEstimate: { revenueCurrency: "HKD", avg: 100 },
      epsRevisions: { upLast7days: 0 },
    });
    expect(forecast.data.epsRevisions).not.toHaveProperty("downLast7Days");
    expect(stored.rawPayload).toMatchObject({
      modules: {
        earningsTrend: { trend: [forecast.data] },
        financialData: { targetLowPrice: 10, targetHighPrice: 20 },
      },
      coverage: {
        missing: expect.arrayContaining([
          "financialData.targetMeanPrice",
          "earningsTrend.+1q.endDate",
          "calendarEvents.earnings.currencyAndFiscalPeriod",
        ]),
      },
    });
    const bundle = {
      schemaVersion: 1 as const,
      markdown: `[${stored.evidenceId}]`,
      frozenEvidence: [storedProfile, stored],
      audit: {
        validCitations: [storedProfile.evidenceId, stored.evidenceId],
        missingCitations: [],
        unusedEvidenceIds: [],
      },
    };
    repository.saveReportSnapshot(sessionId, bundle);
    const saved = repository.getLatestReportSnapshot(sessionId);
    if (!saved) throw new Error("Missing frozen report");
    const view = reportView(saved.bundle);
    expect(view.frozenEvidence[0]?.rawPayload).toMatchObject({
      modules: { assetProfile: { fullTimeEmployees: 1000 } },
    });
    expect(JSON.stringify(view)).not.toContain("Private-text fixture");
    expect(JSON.stringify(view)).not.toContain("中文");
    expect(view.frozenEvidence[1]?.rawPayload).toMatchObject({
      modules: { earningsTrend: { trend: [forecast.data] } },
    });
    expect(evidenceView({ ...stored, url: "https://evil.example/" }).rawPayload).toBeNull();
    expect(evidenceView({ ...stored, title: "Yahoo Finance Estimates: OTHER" }).url).toBeNull();
    const etf = await call("yahoo_profile", { ticker: "SPY" });
    expect(etf.isError).toBe(false);
    expect(etf.data).toMatchObject({
      quoteType: "ETF",
      modules: { summaryDetail: { navPrice: 450 } },
      coverage: { missing: expect.arrayContaining(["assetProfile.industry"]) },
    });
    for (const ticker of ["SPY", "NOANALYST", "BAD", "MALFORMED", "EMPTY", "RATE"]) {
      const failure = await call("yahoo_estimates", { ticker });
      expect(failure.isError, ticker).toBe(true);
      expect(failure.kind).toBe("data_gap");
      expect(failure.data).not.toHaveProperty("partial");
      if (ticker === "RATE") expect(failure.data.status).toBe(429);
      expect(JSON.stringify(failure)).not.toContain("fixture-secret");
    }
    expect((await call("yahoo_profile", { ticker: "../private?token=secret" })).isError).toBe(true);
    expect(repository.listEvidence(foreignId)).toHaveLength(0);
  } finally {
    await server.close();
    repository.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("sanitizes cancellation and future quote observations", async () => {
  const response = await fetchYahooSummary("AAPL", "profile", {
    now,
    client: {
      quoteSummary: async () => ({
        ...fixture("AAPL"),
        price: {
          symbol: "AAPL",
          currency: "USD",
          quoteType: "EQUITY",
          regularMarketTime: new Date("2027-01-01"),
        },
      }),
    },
  });
  expect(response.quoteMarketTime).toBeNull();
  expect(response.coverage.missing).toContain("price.regularMarketTime");
  const signal = AbortSignal.abort();
  await expect(
    fetchYahooSummary("AAPL", "profile", {
      signal,
      client: { quoteSummary: async () => fixture("AAPL") },
    }),
  ).rejects.toThrow("超时或取消");
});

it("rejects contradictory coverage and fiscal periods while preserving independent partial data", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "anchor-yahoo-summary-r1-"));
  const repository = new AnchorRepository(path.join(directory, "anchor.sqlite"));
  const session = repository.createSession({ title: "R1 fixtures", preferredAgent: "agy" }).id;
  const other = repository.createSession({ title: "Other", preferredAgent: "agy" }).id;
  const zero = {
    numberOfAnalystOpinions: 0,
    targetLowPrice: 80,
    targetMeanPrice: 100,
    targetHighPrice: 120,
    targetMedianPrice: 100,
    recommendationMean: 1.5,
    recommendationKey: "buy",
  };
  const estimate = (period: string, endDate: string, avg = 1) => ({
    period,
    endDate,
    earningsEstimate: { avg, numberOfAnalysts: 3, earningsCurrency: "USD" },
  });
  const calendar = {
    earnings: { earningsAverage: 0, earningsLow: -1, earningsHigh: 1, revenueAverage: 100 },
  };
  const zeroEps = {
    period: "0q",
    endDate: "2026-12-31",
    earningsEstimate: { avg: 4, numberOfAnalysts: 0, earningsCurrency: "USD" },
    epsTrend: { current: 4, epsTrendCurrency: "USD" },
    epsRevisions: { upLast7days: 2, epsRevisionsCurrency: "USD" },
  };
  const invalidTrend = [
    estimate("0q", "2025-03-31"),
    estimate("+1q", "2025-03-31"),
    estimate("0y", "2027-12-31"),
    estimate("+1y", "2026-12-31"),
  ];
  const fixtures: Record<string, object> = {
    ZERO: { financialData: zero },
    RATINGZERO: { financialData: { recommendationKey: "buy", numberOfAnalystOpinions: 0 } },
    RATINGINVALID: { financialData: { recommendationKey: "unknown" } },
    RATINGONLY: { financialData: { recommendationKey: "buy" } },
    MIXEDRATING: {
      financialData: { recommendationKey: "buy" },
      calendarEvents: { earnings: { earningsDate: ["2027-01-28"] } },
    },
    EPSZERO: { earningsTrend: { trend: [zeroEps] } },
    MIXED: {
      financialData: zero,
      earningsTrend: {
        trend: [
          {
            ...zeroEps,
            revenueEstimate: { avg: 100, numberOfAnalysts: 2, revenueCurrency: "USD" },
          },
        ],
      },
    },
    DATES: { earningsTrend: { trend: invalidTrend } },
    DATEPART: {
      earningsTrend: {
        trend: [
          estimate("0q", "2026-12-31"),
          estimate("+1q", "2026-12-31"),
          estimate("0y", "2027-06-30"),
          estimate("+1y", "2028-06-30"),
        ],
      },
    },
    FAR: { earningsTrend: { trend: [estimate("0q", "2027-12-31"), estimate("0y", "2025-06-30")] } },
    PENDING: {
      earningsTrend: {
        trend: [
          estimate("0q", "2026-11-30", 0),
          estimate("+1q", "2027-02-28"),
          estimate("0y", "2026-11-30"),
          estimate("+1y", "2027-11-30"),
        ],
      },
    },
    CAL: { calendarEvents: calendar },
    FUND: { defaultKeyStatistics: { totalAssets: 12_500_000_000, yield: 0.02 } },
  };
  const server = new AnchorMcpHttpServer({
    repository,
    yahooSummaryOptions: {
      now,
      client: {
        quoteSummary: async (ticker) => ({
          price: {
            symbol: ticker,
            quoteType: ticker === "FUND" ? "ETF" : "EQUITY",
            currency: "USD",
          },
          ...fixtures[ticker],
        }),
      },
    },
  });
  await server.listen();
  const run = server.registerRun(session);
  const foreign = server.registerRun(other);
  let id = 0;
  const call = async (name: string, args: object, runId = run) => {
    const response = await fetch(server.getEndpointUrl(runId), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++id,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    expect(response.status).toBe(200);
    const responseBody = await response.json();
    const result = responseBody.result;
    expect(Buffer.byteLength(result.content[0].text)).toBeLessThanOrEqual(MAX_MCP_PREVIEW_BYTES);
    return { isError: result.isError === true, ...JSON.parse(result.content[0].text) };
  };
  try {
    for (const ticker of ["ZERO", "RATINGZERO", "RATINGINVALID", "EPSZERO", "DATES", "FAR"]) {
      const result = await call("yahoo_estimates", { ticker });
      expect(result).toMatchObject({ isError: true, kind: "data_gap" });
      const stored = repository.getEvidence(session, result.evidenceId);
      if (!stored) throw new Error("Missing gap");
      const gap = await call("get_evidence", { evidenceId: result.evidenceId, path: "arguments" });
      expect(stored.rawPayload).toMatchObject({ arguments: gap.data });
      expect(gap.data.missing).toContain("analystCoverage");
      expect(evidenceView(stored).rawPayload).toBeNull();
      if (ticker === "ZERO") {
        expect(gap.data.analystCounts).toEqual({ "financialData.numberOfAnalystOpinions": 0 });
        expect(gap.data.missing).toEqual(
          expect.arrayContaining([
            "financialData.targetMeanPrice",
            "financialData.recommendationMean",
            "financialData.analystCoverage",
          ]),
        );
      }
      if (ticker === "RATINGZERO") {
        expect(gap.data.analystCounts).toEqual({ "financialData.numberOfAnalystOpinions": 0 });
        expect(gap.data.missing).toContain("financialData.recommendationKey");
      }
      if (ticker === "RATINGINVALID")
        expect(gap.data.missing).toContain("financialData.recommendationKey");
      if (ticker === "EPSZERO") {
        expect(gap.data.analystCounts).toEqual({
          "earningsTrend.0q.earningsEstimate.numberOfAnalysts": 0,
        });
        expect(gap.data.missing).toContain("earningsTrend.0q.epsTrend.current");
      }
      if (ticker === "DATES")
        expect(gap.data.missing).toEqual(
          expect.arrayContaining([
            "earningsTrend.0q.endDate",
            "earningsTrend.+1q.endDate",
            "earningsTrend.0y.endDate",
            "earningsTrend.+1y.endDate",
          ]),
        );
    }
    for (const ticker of [
      "MIXED",
      "DATEPART",
      "PENDING",
      "CAL",
      "FUND",
      "RATINGONLY",
      "MIXEDRATING",
    ]) {
      const result = await call(ticker === "FUND" ? "yahoo_profile" : "yahoo_estimates", {
        ticker,
      });
      expect(result).toMatchObject({
        kind: "data",
        isError: false,
        coverageGapId: expect.stringMatching(/^ev_/),
      });
      const stored = repository.getEvidence(session, result.evidenceId);
      if (!stored) throw new Error("Missing data");
      const raw = await call("get_evidence", { evidenceId: result.evidenceId });
      expect(stored.rawPayload).toEqual(raw.data);
      expect(await call("get_evidence", { evidenceId: result.evidenceId }, foreign)).toMatchObject({
        isError: true,
      });
      expect(repository.getEvidence(session, result.coverageGapId)).toMatchObject({
        kind: "data_gap",
        rawPayload: { partial: true },
      });
      repository.saveReportSnapshot(session, {
        schemaVersion: 1,
        markdown: `[${stored.evidenceId}]`,
        frozenEvidence: [stored],
        audit: { validCitations: [stored.evidenceId], missingCitations: [], unusedEvidenceIds: [] },
      });
      const saved = repository.getLatestReportSnapshot(session);
      if (!saved) throw new Error("Missing frozen snapshot");
      const projected = reportView(saved.bundle).frozenEvidence[0]?.rawPayload;
      const data = raw.data;
      expect(projected).toMatchObject({
        modules: data.modules,
        coverage: { complete: null, missing: expect.arrayContaining(data.coverage.missing) },
      });
      if (ticker === "RATINGONLY" || ticker === "MIXEDRATING") {
        const rating = await call("get_evidence", {
          evidenceId: result.evidenceId,
          path: "modules.financialData",
        });
        expect(rating.data).toEqual({ recommendationKey: "buy" });
        expect(data.modules.financialData).toEqual(rating.data);
        expect(result.data.modules.financialData).toEqual(rating.data);
        expect(data.coverage.missing).toContain("financialData.numberOfAnalystOpinions");
        expect(data.coverage.missing).not.toContain("analystCoverage");
        expect(repository.getEvidence(session, result.coverageGapId)?.rawPayload).toMatchObject({
          arguments: { missing: expect.arrayContaining(["financialData.numberOfAnalystOpinions"]) },
        });
      }
      if (ticker === "MIXED") {
        expect(data.modules.financialData).toEqual({ numberOfAnalystOpinions: 0 });
        expect(data.modules.earningsTrend.trend[0]).toMatchObject({
          earningsEstimate: { numberOfAnalysts: 0 },
          revenueEstimate: { avg: 100, numberOfAnalysts: 2 },
        });
        expect(data.modules.earningsTrend.trend[0].earningsEstimate).not.toHaveProperty("avg");
        expect(data.modules.earningsTrend.trend[0].epsTrend).not.toHaveProperty("current");
        expect(data.modules.earningsTrend.trend[0].epsRevisions).not.toHaveProperty("upLast7days");
      }
      if (ticker === "DATEPART") {
        expect(data.modules.earningsTrend.trend.map((r: { period: string }) => r.period)).toEqual([
          "0y",
          "+1y",
        ]);
        expect(data.coverage.missing).toEqual(
          expect.arrayContaining(["earningsTrend.0q.endDate", "earningsTrend.+1q.endDate"]),
        );
      }
      if (ticker === "PENDING") {
        expect(
          data.modules.earningsTrend.trend.map((r: { endDate: string }) => r.endDate.slice(0, 10)),
        ).toEqual(["2026-11-30", "2027-02-28", "2026-11-30", "2027-11-30"]);
        expect(data.modules.earningsTrend.trend[0].earningsEstimate.avg).toBe(0);
      }
      if (ticker === "CAL") {
        expect(data.modules.calendarEvents.earnings).toEqual({
          ...calendar.earnings,
          earningsDate: [],
          earningsCallDate: [],
        });
        expect(data.coverage.missing).toEqual(
          expect.arrayContaining([
            "calendarEvents.earnings.earningsDate",
            "calendarEvents.earnings.currencyAndFiscalPeriod",
            "calendarEvents.earnings.numberOfAnalysts",
          ]),
        );
      }
      if (ticker === "FUND") {
        expect(data.modules.defaultKeyStatistics).toEqual({
          totalAssets: 12_500_000_000,
          yield: 0.02,
        });
        expect(data.coverage.missing).toEqual(
          expect.arrayContaining([
            "defaultKeyStatistics.currency",
            "defaultKeyStatistics.fundReportingPeriod",
          ]),
        );
        expect(data.units.fundYield).toContain("fraction");
      }
    }
  } finally {
    await server.close();
    repository.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

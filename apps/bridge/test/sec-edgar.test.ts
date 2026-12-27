import type { EvidenceRecord } from "@anchor/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AnchorRepository } from "../src/db/repository.js";
import { DataSourceError } from "../src/mcp/providers/data-source-error.js";
import {
  DEFAULT_SEC_USER_AGENT,
  SEC_COMPANY_FACTS_URL_PREFIX,
  SEC_TICKERS_URL,
  fetchSecStatements,
  resetSecEdgarStateForTest,
} from "../src/mcp/providers/sec-edgar.js";
import { AnchorMcpHttpServer } from "../src/mcp/server.js";
import { evidenceView } from "../src/server/evidence-view.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeTickersPayload() {
  return {
    "0": { cik_str: 320193, ticker: "AAPL", title: "Apple Inc." },
    "1": { cik_str: 789019, ticker: "MSFT", title: "MICROSOFT CORP" },
  };
}

function makeAaplFactsPayload() {
  return {
    cik: 320193,
    entityName: "Apple Inc.",
    facts: {
      "us-gaap": {
        RevenueFromContractWithCustomerExcludingAssessedTax: {
          units: {
            USD: [
              // Annual 10-K (3 periods + 1 older 4th period to verify limit=3)
              {
                start: "2022-09-25",
                end: "2023-09-30",
                val: 383_285_000_000,
                accn: "0000320193-23-000106",
                fy: 2023,
                fp: "FY",
                form: "10-K",
                filed: "2023-11-03",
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
              {
                start: "2024-09-29",
                end: "2025-09-27",
                val: 416_000_000_000,
                accn: "0000320193-25-000099",
                fy: 2025,
                fp: "FY",
                form: "10-K",
                filed: "2025-11-01",
              },
              {
                start: "2021-09-26",
                end: "2022-09-24",
                val: 394_328_000_000,
                accn: "0000320193-22-000108",
                fy: 2022,
                fp: "FY",
                form: "10-K",
                filed: "2022-10-28",
              },
              // Standalone 10-Q (90 days) vs YTD 9M 10-Q (270 days - must be excluded)
              {
                start: "2025-03-30",
                end: "2025-06-28",
                val: 95_000_000_000,
                accn: "0000320193-25-000070",
                fy: 2025,
                fp: "Q3",
                form: "10-Q",
                filed: "2025-08-01",
              },
              {
                start: "2024-09-29",
                end: "2025-06-28",
                val: 310_000_000_000,
                accn: "0000320193-25-000070",
                fy: 2025,
                fp: "Q3",
                form: "10-Q",
                filed: "2025-08-01",
              },
            ],
          },
        },
        NetIncomeLoss: {
          units: {
            USD: [
              {
                start: "2024-09-29",
                end: "2025-09-27",
                val: 105_000_000_000,
                accn: "0000320193-25-000099",
                fy: 2025,
                fp: "FY",
                form: "10-K",
                filed: "2025-11-01",
              },
            ],
          },
        },
        EarningsPerShareDiluted: {
          units: {
            "USD/shares": [
              {
                start: "2024-09-29",
                end: "2025-09-27",
                val: 6.85,
                accn: "0000320193-25-000099",
                fy: 2025,
                fp: "FY",
                form: "10-K",
                filed: "2025-11-01",
              },
            ],
          },
        },
        NetCashProvidedByUsedInOperatingActivities: {
          units: {
            USD: [
              {
                start: "2024-09-29",
                end: "2025-09-27",
                val: 120_000_000_000,
                accn: "0000320193-25-000099",
                fy: 2025,
                fp: "FY",
                form: "10-K",
                filed: "2025-11-01",
              },
              {
                start: "2023-10-01",
                end: "2024-09-28",
                val: 118_000_000_000,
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
          units: {
            USD: [
              {
                start: "2024-09-29",
                end: "2025-09-27",
                val: 10_500_000_000,
                accn: "0000320193-25-000099",
                fy: 2025,
                fp: "FY",
                form: "10-K",
                filed: "2025-11-01",
              },
              // Missing 2024 capex -> freeCashFlow must be null for 2024
            ],
          },
        },
        Assets: {
          units: {
            USD: [
              {
                end: "2025-09-27",
                val: 365_000_000_000,
                accn: "0000320193-25-000099",
                fy: 2025,
                fp: "FY",
                form: "10-K",
                filed: "2025-11-01",
              },
            ],
          },
        },
      },
    },
  };
}

async function rpc(server: AnchorMcpHttpServer, runId: string, method: string, params: object) {
  const response = await fetch(server.getEndpointUrl(runId), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = (await response.json()) as {
    result?: { content?: Array<{ text?: string }>; isError?: boolean };
  };
  const result = body.result ?? {};
  const text = result.content?.[0]?.text;
  return {
    status: response.status,
    result,
    payload: text ? (JSON.parse(text) as Record<string, unknown>) : undefined,
  };
}

describe("SEC EDGAR free financial statements fallback (TC-C11)", () => {
  beforeEach(() => {
    resetSecEdgarStateForTest();
  });

  it("extracts up to 3 ordered annual periods, computes FCF from same accession, and returns null for missing metrics", async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === SEC_TICKERS_URL) return jsonResponse(makeTickersPayload());
      if (url === `${SEC_COMPANY_FACTS_URL_PREFIX}0000320193.json`) {
        return jsonResponse(makeAaplFactsPayload());
      }
      return jsonResponse({}, 404);
    });

    const result = await fetchSecStatements({
      ticker: "aapl",
      statement: "all",
      period: "annual",
      limit: 3,
      fetchImpl: mockFetch as unknown as typeof fetch,
      minIntervalMs: 0,
      now: () => "2026-12-26T00:00:00.000Z",
    });

    expect(result.ticker).toBe("AAPL");
    expect(result.cik).toBe("0000320193");
    expect(result.entityName).toBe("Apple Inc.");
    expect(result.sourceUrl).toBe(`${SEC_COMPANY_FACTS_URL_PREFIX}0000320193.json`);
    expect(result.periods).toHaveLength(3);
    expect(result.periods.map((p) => p.periodEnd)).toEqual([
      "2025-09-27",
      "2024-09-28",
      "2023-09-30",
    ]);

    const fy2025 = result.periods[0];
    expect(fy2025?.form).toBe("10-K");
    expect(fy2025?.filed).toBe("2025-11-01");
    expect(fy2025?.accession).toBe("0000320193-25-000099");
    expect(fy2025?.currency).toBe("USD");
    expect(fy2025?.metrics.revenue).toBe(416_000_000_000);
    expect(fy2025?.metrics.netIncome).toBe(105_000_000_000);
    expect(fy2025?.metrics.epsDiluted).toBe(6.85);
    expect(fy2025?.metrics.totalAssets).toBe(365_000_000_000);
    expect(fy2025?.metrics.operatingCashFlow).toBe(120_000_000_000);
    expect(fy2025?.metrics.capex).toBe(10_500_000_000);
    // FCF = CFO - abs(capex)
    expect(fy2025?.metrics.freeCashFlow).toBe(109_500_000_000);
    // Missing metrics MUST be null, never 0
    expect(fy2025?.metrics.grossProfit).toBeNull();
    expect(fy2025?.metrics.totalLiabilities).toBeNull();

    // 2024 has CFO but missing capex -> freeCashFlow must be null
    expect(result.periods[1]?.metrics.freeCashFlow).toBeNull();

    // Quarterly mode excludes 9M YTD facts and keeps standalone 90-day 10-Q
    const quarterly = await fetchSecStatements({
      ticker: "AAPL",
      statement: "income_statement",
      period: "quarterly",
      fetchImpl: mockFetch as unknown as typeof fetch,
      minIntervalMs: 0,
    });
    expect(quarterly.periods).toHaveLength(1);
    expect(quarterly.periods[0]?.metrics.revenue).toBe(95_000_000_000);
    expect(quarterly.periods[0]?.form).toBe("10-Q");
  });

  it("enforces User-Agent header, redirect: error, and minimum interval rate limiting", async () => {
    const timestamps: number[] = [];
    const seenInits: RequestInit[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      timestamps.push(Date.now());
      if (init) seenInits.push(init);
      const url = String(input);
      if (url === SEC_TICKERS_URL) return jsonResponse(makeTickersPayload());
      return jsonResponse(makeAaplFactsPayload());
    });

    await fetchSecStatements({
      ticker: "AAPL",
      fetchImpl: mockFetch as unknown as typeof fetch,
      minIntervalMs: 40,
    });

    expect(seenInits).toHaveLength(2);
    for (const init of seenInits) {
      expect(init.redirect).toBe("error");
      const headers = init.headers as Record<string, string>;
      expect(headers["User-Agent"]).toBe(DEFAULT_SEC_USER_AGENT);
    }
    expect((timestamps[1] ?? 0) - (timestamps[0] ?? 0)).toBeGreaterThanOrEqual(30);
  });

  it("throws DataSourceError on SSL/network/403/429 failures and records data_gap via MCP sec_statements", async () => {
    const sslFailFetch = vi.fn(async () => {
      throw new Error("SSL_ERROR_SYSCALL");
    });

    await expect(
      fetchSecStatements({
        ticker: "AAPL",
        fetchImpl: sslFailFetch as unknown as typeof fetch,
        minIntervalMs: 0,
      }),
    ).rejects.toBeInstanceOf(DataSourceError);

    const rateLimitedFetch = vi.fn(async () => jsonResponse({ error: "Too Many Requests" }, 429));
    await expect(
      fetchSecStatements({
        ticker: "AAPL",
        fetchImpl: rateLimitedFetch as unknown as typeof fetch,
        minIntervalMs: 0,
      }),
    ).rejects.toMatchObject({
      code: "DATA_SOURCE_ERROR",
      source: "sec:edgar",
      status: 429,
    });

    // End-to-end MCP tool call: failure gracefully writes data_gap without uncaught error
    const repository = new AnchorRepository(":memory:");
    const sessionId = repository.createSession({ title: "SEC Gap", preferredAgent: "codex" }).id;
    const server = new AnchorMcpHttpServer({
      repository,
      now: () => "2026-12-26T00:00:00.000Z",
      providers: {
        secStatements: async () => {
          throw new DataSourceError({
            source: "sec:edgar",
            message: "ECONNRESET",
            guidance: "Fallback to quote/profile.",
          });
        },
      },
    });
    await server.listen();
    try {
      const runId = server.registerRun(sessionId, { turnId: "turn-1" });
      const call = await rpc(server, runId, "tools/call", {
        name: "sec_statements",
        arguments: { ticker: "AAPL", period: "annual" },
      });
      expect(call.result.isError).toBe(true);
      expect(call.payload?.kind).toBe("data_gap");
      const records = repository.listEvidence(sessionId);
      expect(records).toHaveLength(1);
      expect(records[0]?.kind).toBe("data_gap");
      expect(records[0]?.source).toBe("sec:statements");
    } finally {
      await server.close();
    }
  });

  it("projects sec:statements strictly through evidenceView whitelist and rejects untrusted URLs", () => {
    const validRecord: EvidenceRecord = {
      evidenceId: "ev_1234abcd",
      sessionId: "sess-1",
      kind: "data",
      source: "sec:statements",
      title: "SEC Financial Statements: AAPL (annual)",
      url: `${SEC_COMPANY_FACTS_URL_PREFIX}0000320193.json`,
      asOf: "2026-12-26T00:00:00.000Z",
      createdAt: "2026-12-26T00:00:00.000Z",
      summary: "AAPL SEC statements",
      contentHash: "hash",
      rawPayload: {
        ticker: "AAPL",
        cik: "0000320193",
        entityName: "Apple Inc.",
        statement: "all",
        period: "annual",
        sourceUrl: `${SEC_COMPANY_FACTS_URL_PREFIX}0000320193.json`,
        asOf: "2026-12-26T00:00:00.000Z",
        secretField: "must-not-leak",
        periods: [
          {
            periodEnd: "2025-09-27",
            fiscalYear: 2025,
            fiscalPeriod: "FY",
            form: "10-K",
            filed: "2025-11-01",
            accession: "0000320193-25-000099",
            currency: "USD",
            unit: "USD",
            sourceUrl: `${SEC_COMPANY_FACTS_URL_PREFIX}0000320193.json`,
            extraUnknown: "strip-me",
            metrics: {
              revenue: 416_000_000_000,
              freeCashFlow: 109_500_000_000,
              grossProfit: null,
              injectedMetric: 999,
            },
          },
        ],
        coverage: {
          source: "sec:edgar",
          standard: "us-gaap",
          requestedLimit: 3,
          returnedPeriods: 1,
          missingMetrics: ["grossProfit", "evilMetric"],
        },
      },
    };

    const view = evidenceView(validRecord);
    expect(view.url).toBe(`${SEC_COMPANY_FACTS_URL_PREFIX}0000320193.json`);
    const projected = view.rawPayload as Record<string, unknown>;
    expect(projected).toMatchObject({
      ticker: "AAPL",
      cik: "0000320193",
      entityName: "Apple Inc.",
      statement: "all",
      period: "annual",
      sourceUrl: `${SEC_COMPANY_FACTS_URL_PREFIX}0000320193.json`,
      periods: [
        {
          periodEnd: "2025-09-27",
          form: "10-K",
          accession: "0000320193-25-000099",
          metrics: {
            revenue: 416_000_000_000,
            freeCashFlow: 109_500_000_000,
            grossProfit: null,
          },
        },
      ],
      coverage: {
        source: "sec:edgar",
        standard: "us-gaap",
        missingMetrics: ["grossProfit"],
      },
    });
    expect(projected).not.toHaveProperty("secretField");
    expect((projected.periods as Array<Record<string, unknown>>)[0]).not.toHaveProperty(
      "extraUnknown",
    );
    expect(
      (projected.periods as Array<Record<string, unknown>>)[0]?.metrics as Record<string, unknown>,
    ).not.toHaveProperty("injectedMetric");

    // Untrusted sourceUrl must be rejected (null)
    const evilUrlRecord: EvidenceRecord = {
      ...validRecord,
      url: "https://evil.example/CIK0000320193.json",
      rawPayload: {
        ...(validRecord.rawPayload as Record<string, unknown>),
        sourceUrl: "https://evil.example/CIK0000320193.json",
      },
    };
    expect(evidenceView(evilUrlRecord).url).toBeNull();
    expect(evidenceView(evilUrlRecord).rawPayload).toBeNull();
  });

  it("prefers non-perShare anchorFact and keeps period.unit as currency instead of USD/shares", async () => {
    const factsWithNewerEps = {
      cik: 320193,
      entityName: "Apple Inc.",
      facts: {
        "us-gaap": {
          Revenues: {
            units: {
              USD: [
                {
                  start: "2024-09-29",
                  end: "2025-09-27",
                  val: 416_000_000_000,
                  accn: "0000320193-25-000099",
                  fy: 2025,
                  fp: "FY",
                  form: "10-K",
                  filed: "2025-11-01",
                },
              ],
            },
          },
          EarningsPerShareDiluted: {
            units: {
              "USD/shares": [
                {
                  start: "2024-09-29",
                  end: "2025-09-27",
                  val: 6.9,
                  accn: "0000320193-25-000150",
                  fy: 2025,
                  fp: "FY",
                  form: "10-K/A",
                  filed: "2025-12-01",
                },
                {
                  start: "2023-10-01",
                  end: "2024-09-28",
                  val: 6.1,
                  accn: "0000320193-24-000123",
                  fy: 2024,
                  fp: "FY",
                  form: "10-K",
                  filed: "2024-11-01",
                },
              ],
            },
          },
        },
      },
    };

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === SEC_TICKERS_URL) return jsonResponse(makeTickersPayload());
      return jsonResponse(factsWithNewerEps);
    });

    const result = await fetchSecStatements({
      ticker: "AAPL",
      statement: "income_statement",
      period: "annual",
      fetchImpl: mockFetch as unknown as typeof fetch,
      minIntervalMs: 0,
    });

    // 2025 period prefers Revenues (non-perShare) over newer-filed EPS
    expect(result.periods[0]?.accession).toBe("0000320193-25-000099");
    expect(result.periods[0]?.unit).toBe("USD");
    // 2024 period only has EPS (USD/shares) -> period.unit still resolves to currency "USD"
    expect(result.periods[1]?.currency).toBe("USD");
    expect(result.periods[1]?.unit).toBe("USD");
  });
});

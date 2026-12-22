import { mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnchorRepository } from "../src/db/repository.js";
import { fetchYahooMarketView } from "../src/mcp/providers/market-macro.js";
import * as yahoo from "../src/mcp/providers/yahoo.js";
import { AnchorMcpHttpServer, MAX_MCP_PREVIEW_BYTES } from "../src/mcp/server.js";
import { evidenceView } from "../src/server/evidence-view.js";

type Rpc = { statusCode: number; result: Record<string, unknown> };

function callMcp(
  port: number,
  runId: string,
  name: string,
  args: Record<string, unknown>,
): Promise<Rpc> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name, arguments: args },
    });
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method: "POST",
        path: `/mcp/${runId}`,
        headers: {
          Host: `127.0.0.1:${port}`,
          Accept: "application/json, text/event-stream",
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(body)),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
              result?: Record<string, unknown>;
              error?: unknown;
            };
            if (!parsed.result)
              parsed.result = { error: parsed.error, raw: Buffer.concat(chunks).toString("utf8") };
            const text =
              (parsed.result?.content as Array<{ text?: string }> | undefined)?.[0]?.text ??
              JSON.stringify(parsed.result ?? parsed.error ?? {});
            resolve({
              statusCode: response.statusCode ?? 0,
              result: JSON.parse(text) as Record<string, unknown>,
            });
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

function listMcp(port: number, runId: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method: "POST",
        path: `/mcp/${runId}`,
        headers: {
          Host: `127.0.0.1:${port}`,
          Accept: "application/json, text/event-stream",
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(body)),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
              result?: { tools?: Array<{ name?: string }> };
            };
            resolve((parsed.result?.tools ?? []).flatMap((tool) => (tool.name ? [tool.name] : [])));
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

describe("RP-03E market and macro MCP tools", () => {
  let tempDir: string;
  let repository: AnchorRepository;
  let sessionId: string;
  let otherSessionId: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), "anchor-rp03e-test-"));
    repository = new AnchorRepository(path.join(tempDir, "anchor.sqlite"));
    sessionId = repository.createSession({ title: "Market macro", preferredAgent: "agy" }).id;
    otherSessionId = repository.createSession({ title: "Other session", preferredAgent: "agy" }).id;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    repository.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("drops market quotes with mismatched identity, invalid currency, or unknown observed time", async () => {
    const quote = vi.spyOn(yahoo, "fetchYahooQuote");
    const base = {
      ticker: "AAPL",
      shortName: "Apple Inc.",
      longName: null,
      price: 100,
      currency: "USD",
      changePercent: null,
      marketCap: null,
      marketSymbolKnown: true,
      marketTimeKnown: true,
      asOf: "2026-12-21T20:00:00.000Z",
      sourceUrl: "https://finance.yahoo.com/quote/AAPL",
    };
    quote
      .mockResolvedValueOnce({ ...base, ticker: "MSFT" })
      .mockResolvedValueOnce({ ...base, currency: "US" })
      .mockResolvedValueOnce({ ...base, marketTimeKnown: false })
      .mockResolvedValueOnce({ ...base, ticker: "META" });
    const result = await fetchYahooMarketView({ symbols: ["AAPL", "MSFT", "GOOG", "META"] });
    expect(result.rows.map((row) => row.symbol)).toEqual(["META"]);
    expect(result.coverage.missingSymbols).toEqual(["AAPL", "MSFT", "GOOG"]);
    expect(result.rows[0]).toMatchObject({
      symbol: "META",
      currency: "USD",
      observedAt: "2026-12-21T20:00:00.000Z",
      marketTimeKnown: true,
      marketSymbolKnown: true,
    });
  });

  it("lists and calls markets with partial coverage and bounded evidence", async () => {
    const server = new AnchorMcpHttpServer({
      repository,
      providers: {
        marketView: async () => ({
          view: "symbols",
          sampleScope: { kind: "user_symbols", requested: ["AAPL", "BAD"], returned: 1, limit: 2 },
          observedAt: "2026-12-21T20:00:00.000Z",
          rows: [
            {
              symbol: "AAPL",
              shortName: "Apple Inc.",
              price: 100,
              currency: "USD",
              changePercent: 1.2,
              marketCap: 1_000,
              observedAt: "2026-12-21T20:00:00.000Z",
              marketTimeKnown: true,
              marketSymbolKnown: true,
            },
          ],
          coverage: { fields: ["symbol", "price"], missingSymbols: ["BAD"], complete: false },
          sourceUrl: "https://finance.yahoo.com/markets/",
          asOf: "2026-12-21T20:00:00.000Z",
        }),
      },
    });
    const { port } = await server.listen(0);
    const runId = server.registerRun(sessionId);
    try {
      const tools = await listMcp(port, runId);
      expect(tools).toEqual(expect.arrayContaining(["markets", "macro_series", "screen"]));
      const response = await callMcp(port, runId, "markets", {
        symbols: ["AAPL", "BAD"],
        limit: 2,
      });
      if (response.statusCode !== 200) throw new Error(JSON.stringify(response));
      expect(response.result.kind).toBe("data");
      expect(response.result.coverageGapId).toMatch(/^ev_[0-9a-f]{8}$/);
      expect(Buffer.byteLength(JSON.stringify(response.result))).toBeLessThanOrEqual(
        MAX_MCP_PREVIEW_BYTES,
      );
      const records = repository.listEvidence(sessionId);
      expect(records.map((record) => record.source)).toEqual(["yahoo:markets", "yahoo:markets"]);
      expect(records.some((record) => record.kind === "data_gap")).toBe(true);
      const dataRecord = records.find((record) => record.kind === "data");
      if (!dataRecord) throw new Error("Missing markets data evidence");
      const projected = evidenceView(dataRecord);
      expect(projected.rawPayload).toMatchObject({ view: "symbols", rows: [{ symbol: "AAPL" }] });
    } finally {
      await server.close();
    }
  });

  it("records BLS and Treasury-shaped macro evidence, and records provider failures as gaps", async () => {
    const server = new AnchorMcpHttpServer({
      repository,
      providers: {
        macroSeries: async (options) => {
          if (options.seriesId === "DGS10") {
            return {
              seriesId: "DGS10",
              title: "10-year Treasury par yield",
              source: "Treasury",
              frequency: "daily",
              unit: "percent",
              periods: [
                {
                  period: "2026-12-21",
                  date: "2026-12-21",
                  value: 4.25,
                  observationAt: "2026-12-21T00:00:00.000Z",
                  releaseAt: null,
                },
              ],
              coverage: { requested: 1, returned: 1, missingPeriods: [], releaseTimeKnown: false },
              sourceUrl:
                "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve",
              asOf: "2026-12-21T20:00:00.000Z",
            };
          }
          return {
            seriesId: options.seriesId,
            title: "CPI",
            source: "BLS",
            frequency: "monthly",
            unit: "index",
            periods: [
              {
                period: "2026-M10",
                date: "2026-10-01",
                value: 325,
                observationAt: "2026-10-01T00:00:00.000Z",
                releaseAt: null,
              },
            ],
            coverage: { requested: 1, returned: 1, missingPeriods: [], releaseTimeKnown: false },
            sourceUrl: "https://api.bls.gov/publicAPI/v2/timeseries/data/",
            asOf: "2026-12-21T20:00:00.000Z",
          };
        },
      },
    });
    const { port } = await server.listen(0);
    const runId = server.registerRun(sessionId);
    try {
      const cpi = await callMcp(port, runId, "macro_series", { seriesId: "CUSR0000SA0", limit: 1 });
      if (cpi.result.kind !== "data") throw new Error(JSON.stringify(cpi));
      expect(cpi.result.data).toMatchObject({ source: "BLS", frequency: "monthly", unit: "index" });
      const treasury = await callMcp(port, runId, "macro_series", { seriesId: "DGS10", limit: 1 });
      expect(treasury.result.data).toMatchObject({
        source: "Treasury",
        frequency: "daily",
        unit: "percent",
      });
      const gapServer = new AnchorMcpHttpServer({
        repository,
        providers: {
          macroSeries: async () => {
            throw new Error("upstream unavailable");
          },
        },
      });
      const gapAddress = await gapServer.listen(0);
      const gapRun = gapServer.registerRun(sessionId);
      try {
        const gap = await callMcp(gapAddress.port, gapRun, "macro_series", { seriesId: "DGS10" });
        expect(gap.result.kind).toBe("data_gap");
        expect(gap.result.errorCode).toBe("DATA_SOURCE_ERROR");
      } finally {
        await gapServer.close();
      }
    } finally {
      await server.close();
    }
  });

  it("screens annual SEC evidence with same-period and same-unit rows, and isolates sessions", async () => {
    const current = repository.recordEvidence({
      sessionId,
      kind: "data",
      source: "sec:statements",
      title: "AAPL annual",
      asOf: "2026-12-21",
      summary: "fixture",
      rawPayload: {
        cik: "0000000001",
        ticker: "AAA",
        periodType: "annual",
        periods: [
          {
            fiscalPeriod: "FY",
            start: "2025-01-01",
            end: "2025-12-31",
            currency: "USD",
            metrics: {
              revenue: {
                value: 100,
                unit: "USD",
                method: "reported",
                sources: [{ accessionNumber: "0000000001-25-000001" }],
              },
            },
          },
        ],
      },
    });
    const prior = repository.recordEvidence({
      sessionId,
      kind: "data",
      source: "sec:statements",
      title: "AAPL prior",
      asOf: "2026-12-21",
      summary: "fixture",
      rawPayload: {
        cik: "0000000001",
        ticker: "AAA",
        periodType: "annual",
        periods: [
          {
            fiscalPeriod: "FY",
            start: "2024-01-01",
            end: "2024-12-31",
            currency: "USD",
            metrics: {
              revenue: {
                value: 80,
                unit: "USD",
                method: "reported",
                sources: [{ accessionNumber: "0000000001-24-000001" }],
              },
            },
          },
        ],
      },
    });
    const server = new AnchorMcpHttpServer({ repository });
    const { port } = await server.listen(0);
    const runId = server.registerRun(sessionId);
    const otherRun = server.registerRun(otherSessionId);
    try {
      const response = await callMcp(port, runId, "screen", {
        evidenceIds: [current.evidenceId, prior.evidenceId],
        metric: "revenue",
        rankBy: "change_pct",
      });
      if (response.result.kind !== "compute") throw new Error(JSON.stringify(response));
      expect(response.result.data).toMatchObject({
        periodEnd: "2025-12-31",
        ranked: [{ name: "AAA", value: 100, prior: 80, change_pct: 25 }],
      });
      const crossSession = await callMcp(port, otherRun, "screen", {
        evidenceIds: [current.evidenceId],
        metric: "revenue",
      });
      expect(crossSession.result.kind).toBe("data_gap");
    } finally {
      await server.close();
    }
  });

  it("rejects screen rows with invalid CIKs, mismatched CIKs, or invalid currency and units", async () => {
    const createSecEvidence = (
      title: string,
      cik: string,
      currency: string,
      unit: string,
      end: string,
    ) =>
      repository.recordEvidence({
        sessionId,
        kind: "data",
        source: "sec:statements",
        title,
        asOf: "2026-12-21",
        summary: "screen fixture",
        rawPayload: {
          cik,
          ticker: "AAA",
          periodType: "annual",
          periods: [
            {
              fiscalPeriod: "FY",
              start: `${end.slice(0, 4)}-01-01`,
              end,
              currency,
              metrics: {
                revenue: {
                  value: 100,
                  unit,
                  method: "reported",
                  sources: [{ accessionNumber: "0000000001-25-000001" }],
                },
              },
            },
          ],
        },
      });

    const cases = [
      {
        name: "invalid CIK",
        records: [createSecEvidence("bad cik", "123", "USD", "USD", "2025-12-31")],
        reason: "invalid_cik",
      },
      {
        name: "mismatched CIK",
        records: [
          createSecEvidence("current", "0000000001", "USD", "USD", "2025-12-31"),
          createSecEvidence("prior", "0000000002", "USD", "USD", "2024-12-31"),
        ],
        reason: "prior_cik_not_in_current_period",
      },
      {
        name: "invalid currency and unit",
        records: [createSecEvidence("bad units", "0000000001", "BAD", "BAD", "2025-12-31")],
        reason: "invalid_currency",
      },
    ];

    const server = new AnchorMcpHttpServer({ repository });
    const { port } = await server.listen(0);
    const runId = server.registerRun(sessionId);
    try {
      for (const testCase of cases) {
        const response = await callMcp(port, runId, "screen", {
          evidenceIds: testCase.records.map((record) => record.evidenceId),
          metric: "revenue",
          rankBy: "value",
        });
        expect(response.result.kind, testCase.name).toBe("data_gap");
        const gap = repository.getEvidence(sessionId, response.result.evidenceId as string);
        expect(gap?.kind, testCase.name).toBe("data_gap");
        expect(gap?.rawPayload).toMatchObject({
          arguments: {
            exclusions: expect.arrayContaining([
              expect.objectContaining({ reason: testCase.reason }),
            ]),
          },
        });
      }
      expect(repository.listEvidence(sessionId).some((record) => record.kind === "compute")).toBe(
        false,
      );
    } finally {
      await server.close();
    }
  });
});

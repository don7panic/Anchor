import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnchorRepository } from "../src/db/repository.js";
import { DataSourceError } from "../src/mcp/providers/data-source-error.js";
import {
  MACRO_CACHE_TTL_MS,
  resolveMacroCacheDir,
  writeMacroCache,
} from "../src/mcp/providers/macro-cache.js";
import {
  ALL_MACRO_SERIES_IDS,
  FRED_SERIES,
  FRED_SERIES_IDS,
  MARKET_PRESETS,
  MARKET_PRESET_NAMES,
  fetchMacroSeries,
  fetchYahooMarketView,
} from "../src/mcp/providers/market-macro.js";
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

  it("screens annual Longbridge evidence with same-period and same-unit rows, isolates sessions, and ignores legacy SEC source", async () => {
    const current = repository.recordEvidence({
      sessionId,
      kind: "data",
      source: "longport:statements",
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
      source: "longport:statements",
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
    const legacySec = repository.recordEvidence({
      sessionId,
      kind: "data",
      source: "sec:statements",
      title: "Legacy SEC annual",
      asOf: "2026-12-21",
      summary: "legacy fixture",
      rawPayload: {
        cik: "0000000099",
        ticker: "LEGACY",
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
                sources: [{ accessionNumber: "0000000099-25-000001" }],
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
      const legacyOnly = await callMcp(port, runId, "screen", {
        evidenceIds: [legacySec.evidenceId],
        metric: "revenue",
      });
      expect(legacyOnly.result.kind).toBe("data_gap");
      expect(legacyOnly.result.errorCode).toBe("DATA_SOURCE_ERROR");
      expect(legacyOnly.result.source).toBe("longport:screen");
    } finally {
      await server.close();
    }
  });

  it("rejects Longbridge screen rows with invalid arguments, invalid CIKs, mismatched CIKs, or invalid currency and units", async () => {
    const createLongbridgeEvidence = (
      title: string,
      cik: string,
      currency: string,
      unit: string,
      end: string,
    ) =>
      repository.recordEvidence({
        sessionId,
        kind: "data",
        source: "longport:statements",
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
        records: [createLongbridgeEvidence("bad cik", "123", "USD", "USD", "2025-12-31")],
        reason: "invalid_cik",
      },
      {
        name: "mismatched CIK",
        records: [
          createLongbridgeEvidence("current", "0000000001", "USD", "USD", "2025-12-31"),
          createLongbridgeEvidence("prior", "0000000002", "USD", "USD", "2024-12-31"),
        ],
        reason: "prior_cik_not_in_current_period",
      },
      {
        name: "invalid currency",
        records: [
          createLongbridgeEvidence("bad currency", "0000000001", "usd", "USD", "2025-12-31"),
        ],
        reason: "invalid_currency",
      },
      {
        name: "invalid unit",
        records: [createLongbridgeEvidence("bad unit", "0000000001", "USD", "", "2025-12-31")],
        reason: "invalid_unit",
      },
      {
        name: "mismatched currency across periods",
        records: [
          createLongbridgeEvidence("current usd", "0000000001", "USD", "USD", "2025-12-31"),
          createLongbridgeEvidence("prior hkd", "0000000001", "HKD", "HKD", "2024-12-31"),
        ],
        reason: "prior_currency_unit_mismatch",
      },
    ];

    const server = new AnchorMcpHttpServer({ repository });
    const { port } = await server.listen(0);
    const runId = server.registerRun(sessionId);
    try {
      const missingMetric = await callMcp(port, runId, "screen", {
        evidenceIds: ["ev_deadbeef"],
        metric: "   ",
      });
      expect(missingMetric.result.code).toBe("INVALID_ARGUMENTS");

      const badEvidenceId = await callMcp(port, runId, "screen", {
        evidenceIds: ["not-an-evidence-id"],
        metric: "revenue",
      });
      expect(badEvidenceId.result.code).toBe("INVALID_EVIDENCE_ID");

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

describe("Phase 5 FRED public CSV macro provider and local TTL cache", () => {
  let cacheDir: string;

  beforeEach(() => {
    cacheDir = mkdtempSync(path.join(tmpdir(), "anchor-fred-cache-test-"));
    vi.stubEnv("ANCHOR_MARKET_DATA_DIR", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(cacheDir, { recursive: true, force: true });
  });

  it("TC-FRED-01: parses all 13 whitelisted FRED series with exact metadata and sourceUrl", async () => {
    expect(FRED_SERIES_IDS).toHaveLength(13);
    expect(ALL_MACRO_SERIES_IDS).toEqual(expect.arrayContaining(FRED_SERIES_IDS));

    const fixedNow = () => new Date("2026-12-24T12:00:00.000Z");
    for (const seriesId of FRED_SERIES_IDS) {
      const meta = FRED_SERIES[seriesId];
      const csv = `observation_date,${seriesId}\n2025-10-01,10.5\n2025-11-01,11.25\n`;
      const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
        expect(url).toBe(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${seriesId}`);
        expect(init?.redirect).toBe("error");
        expect(init?.method).toBe("GET");
        return new Response(csv, { status: 200, headers: { "content-type": "text/csv" } });
      });

      const result = await fetchMacroSeries({
        seriesId,
        fetchImpl: fetchMock,
        now: fixedNow,
        cacheDir: null,
      });

      expect(result.seriesId).toBe(seriesId);
      expect(result.source).toBe("FRED");
      expect(result.frequency).toBe(meta.frequency);
      expect(result.unit).toBe(meta.unit);
      expect(result.title).toBe(meta.title);
      expect(result.sourceUrl).toBe(
        `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${seriesId}`,
      );
      expect(result.asOf).toBe("2026-12-24T12:00:00.000Z");
      expect(result.periods).toEqual([
        {
          period: "2025-10-01",
          date: "2025-10-01",
          value: 10.5,
          observationAt: "2025-10-01T00:00:00.000Z",
          releaseAt: null,
        },
        {
          period: "2025-11-01",
          date: "2025-11-01",
          value: 11.25,
          observationAt: "2025-11-01T00:00:00.000Z",
          releaseAt: null,
        },
      ]);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it("TC-FRED-02 & TC-FRED-03: handles BOM, CRLF, missing values, and crops missingPeriods to window", async () => {
    const csv = [
      "\uFEFFDATE,T10Y2Y",
      "2023-12-29,.",
      "2024-01-02,-0.35",
      "2024-01-03,",
      "2024-01-04,-0.30",
      "2024-01-05,NaN",
      "2024-01-08,-0.25",
      "2024-01-09,Infinity",
      "2024-01-10,-0.20",
      "2024-02-30,0.50",
      "2024-01-11,.",
      "2025-01-02,0.15",
      "2025-01-03,-Infinity",
    ].join("\r\n");

    const fetchMock = vi.fn<typeof fetch>(async () => new Response(csv, { status: 200 }));

    const result = await fetchMacroSeries({
      seriesId: "T10Y2Y",
      startYear: 2024,
      endYear: 2024,
      limit: 2,
      fetchImpl: fetchMock,
      now: () => new Date("2026-12-24T12:00:00.000Z"),
      cacheDir: null,
    });

    expect(result.periods.map((p) => [p.date, p.value])).toEqual([
      ["2024-01-08", -0.25],
      ["2024-01-10", -0.2],
    ]);
    // 2023-12-29 excluded by startYear, 2024-01-03 & 2024-01-05 excluded by limit windowStart (2024-01-08),
    // 2025-01-03 excluded by endYear; 2024-01-09 & 2024-01-11 are within window.
    expect(result.coverage.missingPeriods).toEqual(["2024-01-09", "2024-01-11"]);
    expect(result.coverage.requested).toBe(2);
    expect(result.coverage.returned).toBe(2);
  });

  it("TC-FRED-04: rejects non-whitelisted seriesIds without network calls and handles SSRF/size/HTML/HTTP errors", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    for (const badId of ["../etc/passwd", "UNLISTED", "toString", "__proto__"]) {
      await expect(
        fetchMacroSeries({ seriesId: badId, fetchImpl: fetchMock, cacheDir: null }),
      ).rejects.toThrow(DataSourceError);
    }
    expect(fetchMock).not.toHaveBeenCalled();

    // HTML error page
    await expect(
      fetchMacroSeries({
        seriesId: "DFF",
        fetchImpl: async () =>
          new Response("<!DOCTYPE html><html><body>Error</body></html>", { status: 200 }),
        cacheDir: null,
      }),
    ).rejects.toThrow(DataSourceError);

    // All missing values -> empty valid series
    await expect(
      fetchMacroSeries({
        seriesId: "DFF",
        fetchImpl: async () =>
          new Response("observation_date,DFF\n2025-01-01,.\n", { status: 200 }),
        cacheDir: null,
      }),
    ).rejects.toThrow(DataSourceError);

    // HTTP 500
    await expect(
      fetchMacroSeries({
        seriesId: "DFF",
        fetchImpl: async () => new Response("Internal Server Error", { status: 500 }),
        cacheDir: null,
      }),
    ).rejects.toThrow(DataSourceError);

    // Declared Content-Length > 10 MiB
    await expect(
      fetchMacroSeries({
        seriesId: "DFF",
        fetchImpl: async () =>
          new Response("observation_date,DFF\n2025-01-01,4.5\n", {
            status: 200,
            headers: { "content-length": String(10 * 1024 * 1024 + 1) },
          }),
        cacheDir: null,
      }),
    ).rejects.toThrow(DataSourceError);

    // Streamed body > 10 MiB without Content-Length
    const bigChunk = new Uint8Array(6 * 1024 * 1024);
    const oversizedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bigChunk);
        controller.enqueue(bigChunk);
        controller.close();
      },
    });
    await expect(
      fetchMacroSeries({
        seriesId: "DFF",
        fetchImpl: async () => new Response(oversizedStream, { status: 200 }),
        cacheDir: null,
      }),
    ).rejects.toThrow(DataSourceError);

    // Pre-aborted external AbortSignal
    const abortController = new AbortController();
    abortController.abort(new Error("user cancelled"));
    await expect(
      fetchMacroSeries({
        seriesId: "DFF",
        signal: abortController.signal,
        fetchImpl: async (_url, init) => {
          expect(init?.signal?.aborted).toBe(true);
          throw init?.signal?.reason ?? new Error("aborted");
        },
        cacheDir: null,
      }),
    ).rejects.toThrow(DataSourceError);
  });

  it("TC-CACHE-01: caches FRED series atomically on disk, serves different slice params within TTL, and preserves original asOf", async () => {
    const csv = [
      "observation_date,T10Y2Y",
      "2023-06-01,-0.80",
      "2024-06-01,-0.40",
      "2025-06-01,0.25",
    ].join("\n");
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(csv, { status: 200 }));

    const t0 = new Date("2026-12-24T10:00:00.000Z");
    const first = await fetchMacroSeries({
      seriesId: "T10Y2Y",
      limit: 2,
      fetchImpl: fetchMock,
      now: () => t0,
      cacheDir,
    });
    expect(first.asOf).toBe("2026-12-24T10:00:00.000Z");
    expect(first.periods.map((p) => p.date)).toEqual(["2024-06-01", "2025-06-01"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 1 hour later (< 6h daily TTL), different startYear & limit -> cache hit, preserves original asOf
    const t1 = new Date(t0.getTime() + 60 * 60 * 1000);
    const second = await fetchMacroSeries({
      seriesId: "T10Y2Y",
      startYear: 2023,
      endYear: 2024,
      limit: 10,
      fetchImpl: fetchMock,
      now: () => t1,
      cacheDir,
    });
    expect(second.asOf).toBe("2026-12-24T10:00:00.000Z");
    expect(second.periods.map((p) => p.date)).toEqual(["2023-06-01", "2024-06-01"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(readdirSync(cacheDir)).toEqual(["T10Y2Y.json"]);
  });

  it("TC-CACHE-02: refetches after TTL expiry, recovers from corrupted JSON, and cleans up .tmp on write failure", async () => {
    let callCount = 0;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      callCount += 1;
      const val = callCount === 1 ? "0.10" : "0.20";
      return new Response(`observation_date,T10Y2Y\n2025-12-01,${val}\n`, { status: 200 });
    });

    const t0 = new Date("2026-12-24T10:00:00.000Z");
    const first = await fetchMacroSeries({
      seriesId: "T10Y2Y",
      fetchImpl: fetchMock,
      now: () => t0,
      cacheDir,
    });
    expect(first.periods[0]?.value).toBe(0.1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Advance past 6h daily TTL
    const tExpired = new Date(t0.getTime() + MACRO_CACHE_TTL_MS.daily + 1000);
    const second = await fetchMacroSeries({
      seriesId: "T10Y2Y",
      fetchImpl: fetchMock,
      now: () => tExpired,
      cacheDir,
    });
    expect(second.periods[0]?.value).toBe(0.2);
    expect(second.asOf).toBe(tExpired.toISOString());
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Corrupt cache JSON -> graceful live refetch
    writeFileSync(path.join(cacheDir, "T10Y2Y.json"), "{not-valid-json", "utf8");
    const third = await fetchMacroSeries({
      seriesId: "T10Y2Y",
      fetchImpl: fetchMock,
      now: () => tExpired,
      cacheDir,
    });
    expect(third.periods[0]?.value).toBe(0.2);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Write failure (target path is a directory -> rename fails) -> cleans up residual .tmp file
    const failingDir = mkdtempSync(path.join(tmpdir(), "anchor-fred-write-fail-"));
    try {
      mkdirSync(path.join(failingDir, "SOFR.json"));
      const wrote = await writeMacroCache(
        {
          version: 1,
          seriesId: "SOFR",
          title: "SOFR",
          source: "FRED",
          frequency: "daily",
          unit: "percent",
          sourceUrl: "https://fred.stlouisfed.org/graph/fredgraph.csv?id=SOFR",
          fetchedAtMs: t0.getTime(),
          asOf: t0.toISOString(),
          fullPeriods: [],
          missingPeriods: [],
        },
        { cacheDir: failingDir },
      );
      expect(wrote).toBe(false);
      expect(readdirSync(failingDir)).toEqual(["SOFR.json"]);
    } finally {
      rmSync(failingDir, { recursive: true, force: true });
    }
  });

  it("TC-CACHE-03: disables disk cache by default when NODE_ENV=test and cacheDir is omitted", async () => {
    expect(process.env.NODE_ENV).toBe("test");
    expect(resolveMacroCacheDir()).toBeNull();

    vi.stubEnv("ANCHOR_MARKET_DATA_DIR", cacheDir);
    expect(resolveMacroCacheDir()).toBe(path.join(path.resolve(cacheDir), "macro"));
    vi.stubEnv("ANCHOR_MARKET_DATA_DIR", "");

    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response("observation_date,DFF\n2025-12-01,4.33\n", { status: 200 }),
    );
    const fixedNow = () => new Date("2026-12-24T10:00:00.000Z");

    await fetchMacroSeries({ seriesId: "DFF", fetchImpl: fetchMock, now: fixedNow });
    await fetchMacroSeries({ seriesId: "DFF", fetchImpl: fetchMock, now: fixedNow });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("Phase 5 expanded Yahoo market presets and VIX term structure", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function mockQuotesByPrice(prices: Record<string, number>) {
    return vi.spyOn(yahoo, "fetchYahooQuote").mockImplementation(async (symbol) => {
      const price = prices[symbol];
      if (price === undefined) {
        throw new Error(`Missing quote for ${symbol}`);
      }
      return {
        ticker: symbol,
        shortName: symbol,
        longName: null,
        price,
        currency: "USD",
        changePercent: 0.5,
        marketCap: null,
        marketSymbolKnown: true,
        marketTimeKnown: true,
        asOf: "2026-12-24T20:00:00.000Z",
        sourceUrl: `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}`,
      };
    });
  }

  it("TC-MKT-01: supports all 7 market presets and omits termStructure for non-VIX presets", async () => {
    expect(MARKET_PRESET_NAMES).toEqual([
      "major_indices",
      "sector_etfs",
      "fx_commodity",
      "vix_term_structure",
      "cross_asset",
      "commodities",
      "global_indices",
    ]);
    expect(MARKET_PRESETS.vix_term_structure).toEqual([
      "^VIX9D",
      "^VIX",
      "^VIX3M",
      "^VIX6M",
      "^VIX1Y",
    ]);

    mockQuotesByPrice({
      "GC=F": 2650,
      "SI=F": 30.5,
      "CL=F": 70.2,
      "BZ=F": 74.1,
      "NG=F": 3.4,
      "HG=F": 4.1,
    });
    const result = await fetchYahooMarketView({ preset: "commodities" });
    expect(result.view).toBe("preset");
    expect(result.sampleScope.kind).toBe("commodities");
    expect(result.rows).toHaveLength(6);
    expect(result.termStructure).toBeUndefined();
  });

  it("TC-MKT-02: classifies VIX term structure across contango, backwardation, flat, boundaries, and unknown", async () => {
    // 1. Contango: ^VIX = 15, ^VIX3M = 18
    mockQuotesByPrice({
      "^VIX9D": 13.5,
      "^VIX": 15,
      "^VIX3M": 18,
      "^VIX6M": 19.5,
      "^VIX1Y": 21,
    });
    const contango = await fetchYahooMarketView({ preset: "vix_term_structure" });
    expect(contango.termStructure).toEqual({
      regime: "contango",
      frontSymbol: "^VIX",
      backSymbol: "^VIX3M",
      frontValue: 15,
      backValue: 18,
      spread: 3,
      slopePct: 20,
      points: [
        { symbol: "^VIX9D", tenorDays: 9, value: 13.5 },
        { symbol: "^VIX", tenorDays: 30, value: 15 },
        { symbol: "^VIX3M", tenorDays: 90, value: 18 },
        { symbol: "^VIX6M", tenorDays: 180, value: 19.5 },
        { symbol: "^VIX1Y", tenorDays: 365, value: 21 },
      ],
    });

    // 2. Backwardation: ^VIX = 28, ^VIX3M = 23
    mockQuotesByPrice({ "^VIX": 28, "^VIX3M": 23 });
    const backwardation = await fetchYahooMarketView({ preset: "vix_term_structure" });
    expect(backwardation.termStructure?.regime).toBe("backwardation");
    expect(backwardation.termStructure?.spread).toBe(-5);
    expect(backwardation.termStructure?.slopePct).toBe(-17.8571);

    // 3. Flat: ^VIX = 18.0, ^VIX3M = 18.1 (|slopePct| < 1.0%)
    mockQuotesByPrice({ "^VIX": 18.0, "^VIX3M": 18.1 });
    const flat = await fetchYahooMarketView({ preset: "vix_term_structure" });
    expect(flat.termStructure?.regime).toBe("flat");
    expect(flat.termStructure?.spread).toBe(0.1);
    expect(flat.termStructure?.slopePct).toBe(0.5556);

    // 4. Positive boundary: ^VIX = 20, ^VIX3M = 20.2 (slopePct === 1.0 -> contango)
    mockQuotesByPrice({ "^VIX": 20, "^VIX3M": 20.2 });
    const boundaryPos = await fetchYahooMarketView({ preset: "vix_term_structure" });
    expect(boundaryPos.termStructure?.slopePct).toBe(1);
    expect(boundaryPos.termStructure?.regime).toBe("contango");

    // 5. Negative boundary: ^VIX = 20, ^VIX3M = 19.8 (slopePct === -1.0 -> backwardation)
    mockQuotesByPrice({ "^VIX": 20, "^VIX3M": 19.8 });
    const boundaryNeg = await fetchYahooMarketView({ preset: "vix_term_structure" });
    expect(boundaryNeg.termStructure?.slopePct).toBe(-1);
    expect(boundaryNeg.termStructure?.regime).toBe("backwardation");

    // 6. Missing ^VIX3M -> unknown, missing symbol recorded
    mockQuotesByPrice({ "^VIX9D": 14, "^VIX": 16 });
    const missingBack = await fetchYahooMarketView({ preset: "vix_term_structure" });
    expect(missingBack.termStructure?.regime).toBe("unknown");
    expect(missingBack.termStructure?.spread).toBeNull();
    expect(missingBack.termStructure?.slopePct).toBeNull();
    expect(missingBack.coverage.missingSymbols).toEqual(["^VIX3M", "^VIX6M", "^VIX1Y"]);

    // 7. Non-positive ^VIX (<= 0) -> unknown
    mockQuotesByPrice({ "^VIX": 0, "^VIX3M": 18 });
    const zeroFront = await fetchYahooMarketView({ preset: "vix_term_structure" });
    expect(zeroFront.termStructure?.regime).toBe("unknown");
    expect(zeroFront.termStructure?.spread).toBeNull();
    expect(zeroFront.termStructure?.slopePct).toBeNull();
  });
});

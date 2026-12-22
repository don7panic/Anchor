import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { AnchorRepository } from "../src/db/repository.js";
import {
  fetchYahooSummary,
  validateRawYahooSummaryPayload,
} from "../src/mcp/providers/yahoo-summary.js";
import { AnchorMcpHttpServer, MAX_MCP_PREVIEW_BYTES } from "../src/mcp/server.js";
import { evidenceView, reportView } from "../src/server/evidence-view.js";

const now = () => new Date("2026-12-21T20:00:00Z");
const profile = (ticker: string, multiple: number, currency = "USD") => ({
  price: {
    symbol: ticker,
    quoteType: "EQUITY",
    currency,
    regularMarketTime: "2026-12-21T19:00:00Z",
  },
  summaryDetail: {
    currency,
    trailingPE: multiple,
    forwardPE: multiple / 2,
    priceToSalesTrailing12Months: multiple / 4,
  },
  defaultKeyStatistics: {
    trailingEps: 1,
    forwardEps: 2,
    forwardPE: 999,
    priceToBook: multiple,
    enterpriseToRevenue: multiple,
    enterpriseToEbitda: multiple,
    enterpriseValue: 100,
    bookValue: 5,
    mostRecentQuarter: "2026-09-30",
    lastFiscalYearEnd: "2026-06-30",
  },
  financialData: { financialCurrency: currency, ebitda: 10, totalRevenue: 100 },
});
const holding = {
  organization: "fixture-secret-holder",
  reportDate: "2026-09-30",
  position: 100,
  value: 1234,
  pctHeld: 0.2,
  pctChange: -0.01,
  unknown: "fixture-secret",
};
const ownership = (ticker: string) => ({
  price: profile(ticker, 20).price,
  institutionOwnership: {
    ownershipList: Array.from({ length: 40 }, (_, index) => ({ ...holding, position: index + 1 })),
  },
  fundOwnership: {
    ownershipList: [{ ...holding, reportDate: "2026-09-30", value: 2, pctHeld: 0.2 }],
  },
  majorHoldersBreakdown: {
    insidersPercentHeld: 0,
    institutionsPercentHeld: 0.8,
    institutionsCount: 50,
  },
  insiderTransactions: {
    transactions: [
      {
        filerName: "fixture-secret-filer",
        filerRelation: "Officer",
        transactionText: "fixture-secret-transaction",
        startDate: "2026-12-10",
        shares: 3,
        value: 0,
        ownership: "D",
        filerUrl: "https://private.example/secret",
      },
      {
        startDate: "2026-12-11",
        shares: 1,
        value: 1,
        filerName: "second",
        filerRelation: "Officer",
        transactionText: "fixture-second",
      },
    ],
  },
});

it("runs bounded comps and ownership through HTTP and SQLite, with independent sample counts and safe frozen evidence", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "anchor-rp03d-"));
  const repository = new AnchorRepository(path.join(directory, "anchor.sqlite"));
  const sessionId = repository.createSession({ title: "comps", preferredAgent: "agy" }).id;
  const other = repository.createSession({ title: "other", preferredAgent: "agy" }).id;
  const queries: { ticker: string; modules: string[] }[] = [];
  const server = new AnchorMcpHttpServer({
    repository,
    yahooSummaryOptions: {
      now,
      client: {
        quoteSummary: async (ticker, query) => {
          queries.push({ ticker, modules: query.modules });
          if (ticker === "RATE") throw Object.assign(new Error("fixture-secret"), { status: 429 });
          if (ticker === "BAD") return profile("WRONG", 20);
          if (ticker === "EMPTY") return {};
          if (ticker === "FORMAT") return ["fixture-secret"];
          if (ticker === "TIMEOUT")
            throw Object.assign(new Error("fixture-secret"), { name: "TimeoutError" });
          if (query.modules.includes("institutionOwnership")) return ownership(ticker);
          if (ticker === "HK") return profile(ticker, 60, "HKD");
          if (ticker === "LOW") return profile(ticker, 10);
          if (ticker === "HIGH") {
            const p = profile(ticker, 30);
            p.financialData.ebitda = -1;
            return p;
          }
          if (ticker === "NEG") return profile(ticker, -10);
          return profile(ticker, 40);
        },
      },
    },
  });
  await server.listen();
  const run = server.registerRun(sessionId);
  const foreign = server.registerRun(other);
  const brief = server.registerRun(sessionId, { maxToolCalls: 1 });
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
  const get = (evidenceId: string, field?: string) =>
    call("get_evidence", { evidenceId, ...(field ? { path: field } : {}) });
  try {
    const list = await rpc("tools/list", {});
    expect(list.tools.map((t: { name: string }) => t.name)).toEqual(
      expect.arrayContaining([
        "yahoo_comps",
        "yahoo_ownership",
        "yahoo_profile",
        "yahoo_estimates",
      ]),
    );
    for (const peers of [
      ["LOW", "HIGH"],
      Array(9).fill("LOW"),
      ["LOW", "low", "TARGET"],
      ["LOW", "HIGH", "../secret"],
    ]) {
      expect((await call("yahoo_comps", { ticker: "TARGET", peers })).isError).toBe(true);
    }
    expect(queries).toHaveLength(0);
    const result = await call("yahoo_comps", {
      ticker: "target",
      peers: ["LOW", "HIGH", "NEG", "HK", "RATE", "BAD", "low", "target"],
    });
    expect(result.isError).toBe(false);
    expect(queries.map((q) => q.ticker).sort()).toEqual([
      "BAD",
      "HIGH",
      "HK",
      "LOW",
      "NEG",
      "RATE",
      "TARGET",
    ]);
    const stored = repository.getEvidence(sessionId, result.evidenceId);
    if (!stored) throw new Error("missing comps evidence");
    expect(stored.rawPayload).toMatchObject({
      ticker: "TARGET",
      excludedDuplicates: 2,
      comparisonCurrency: "USD",
      observedAt: null,
    });
    const metrics = (await get(result.evidenceId, "metrics")).data;
    expect(metrics[0]).toMatchObject({
      metric: "trailingPE",
      validPeerCount: 2,
      median: 20,
      min: 10,
      max: 30,
      targetPremiumPct: 100,
      peers: expect.arrayContaining([
        { ticker: "HK", value: null, exclusion: "targetCurrencyMismatchOrUnknown" },
        { ticker: "BAD", value: null, exclusion: "identityMismatch" },
      ]),
    });
    expect(metrics[1]).toMatchObject({
      metric: "forwardPE",
      median: 10,
      target: { value: 20 },
      targetPremiumPct: 100,
    });
    expect(metrics[5]).toMatchObject({
      metric: "enterpriseToEbitda",
      validPeerCount: 1,
      median: 10,
      targetPremiumPct: 300,
    });
    for (const metric of metrics) {
      const sorted = metric.peers
        .map((p: { value: number | null }) => p.value)
        .filter((v: number | null) => v !== null)
        .sort((a: number, b: number) => a - b);
      expect(metric.validPeerCount).toBe(sorted.length);
      expect(metric.median).toBe(
        (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2,
      );
    }
    expect(repository.getEvidence(sessionId, result.coverageGapId)).toMatchObject({
      kind: "data_gap",
      rawPayload: {
        partial: true,
        arguments: {
          failures: expect.arrayContaining([
            { ticker: "RATE", failure: "httpError", httpStatus: 429 },
          ]),
        },
      },
    });
    expect((await call("get_evidence", { evidenceId: result.evidenceId }, foreign)).isError).toBe(
      true,
    );
    expect(evidenceView(stored).rawPayload).toMatchObject({ metrics });
    expect(
      evidenceView({ ...stored, url: "https://private.example/secret" }).rawPayload,
    ).toBeNull();
    const maximum = await call("yahoo_comps", {
      ticker: "TARGET",
      peers: ["P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8"],
    });
    expect(maximum.truncated).toBe(true);
    expect(maximum.coverageGapId).toMatch(/^ev_/);
    expect((await get(maximum.evidenceId, "metrics[0]")).data).toMatchObject({
      validPeerCount: 8,
      median: 40,
      targetPremiumPct: 0,
    });
    expect((await get(maximum.evidenceId, "samples[8].ticker")).data).toBe("P8");
    const noPeers = await call("yahoo_comps", { ticker: "TARGET", peers: ["NEG", "HK", "EMPTY"] });
    expect((await get(noPeers.evidenceId, "metrics[0]")).data).toMatchObject({
      validPeerCount: 0,
      median: null,
      min: null,
      max: null,
      targetPremiumPct: null,
    });
    for (const ticker of ["RATE", "BAD", "EMPTY", "FORMAT", "TIMEOUT", "NEG"]) {
      const failure = await call("yahoo_comps", { ticker, peers: ["LOW", "HIGH", "HK"] });
      expect(failure.isError).toBe(true);
      expect(repository.getEvidence(sessionId, failure.evidenceId)?.kind).toBe("data_gap");
      expect(JSON.stringify(failure)).not.toContain("fixture-secret");
    }
    const own = await call("yahoo_ownership", { ticker: "AAPL" });
    expect(own.isError).toBe(false);
    const raw = repository.getEvidence(sessionId, own.evidenceId);
    if (!raw) throw new Error("missing ownership evidence");
    expect(queries.at(-1)?.modules).toEqual([
      "price",
      "institutionOwnership",
      "fundOwnership",
      "majorHoldersBreakdown",
      "insiderTransactions",
    ]);
    expect(
      (await get(own.evidenceId, "modules.institutionOwnership.ownershipList")).data,
    ).toHaveLength(30);
    expect((await get(own.evidenceId, "modules.fundOwnership.ownershipList[0]")).data).toEqual({
      organization: holding.organization,
      reportDate: "2026-09-30T00:00:00.000Z",
      value: 2,
      pctHeld: 0.2,
      position: 100,
      pctChange: -0.01,
      sourceIndex: 0,
    });
    expect(raw.rawPayload).toMatchObject({
      observedAt: null,
      modules: {
        majorHoldersBreakdown: {
          reportDate: null,
          insidersPercentHeld: 0,
          institutionsPercentHeld: 0.8,
        },
        insiderTransactions: {
          transactions: [
            {
              filerName: "fixture-secret-filer",
              filerRelation: "Officer",
              transactionText: "fixture-secret-transaction",
              startDate: "2026-12-10T00:00:00.000Z",
              shares: 3,
              value: 0,
              ownership: "D",
              sourceIndex: 0,
            },
            {
              filerName: "second",
              startDate: "2026-12-11T00:00:00.000Z",
              shares: 1,
              value: 1,
              sourceIndex: 1,
            },
          ],
          valueCurrency: null,
        },
      },
      coverage: {
        missing: expect.arrayContaining([
          "institutionOwnership.ownershipList.limit",
          "fundOwnership.valueCurrency",
          "majorHoldersBreakdown.reportDate",
          "complete13FForm4History",
        ]),
      },
    });
    expect(JSON.stringify(raw.rawPayload)).not.toContain("private.example");
    const publiclyVisible = evidenceView(raw);
    expect(JSON.stringify(publiclyVisible)).not.toContain("fixture-secret");
    expect(publiclyVisible.rawPayload).toMatchObject({
      ticker: "AAPL",
      modules: {
        institutionOwnership: {
          ownershipList: expect.arrayContaining([
            {
              reportDate: "2026-09-30T00:00:00.000Z",
              position: 1,
              value: 1234,
              pctHeld: 0.2,
              pctChange: -0.01,
              sourceIndex: 0,
            },
          ]),
        },
      },
    });
    expect(evidenceView({ ...raw, title: "wrong symbol" }).rawPayload).toBeNull();
    const bundle = {
      schemaVersion: 1 as const,
      markdown: `[${stored.evidenceId}] [${raw.evidenceId}]`,
      frozenEvidence: [stored, raw],
      audit: {
        validCitations: [stored.evidenceId, raw.evidenceId],
        missingCitations: [],
        unusedEvidenceIds: [],
      },
    };
    repository.saveReportSnapshot(sessionId, bundle);
    const saved = repository.getLatestReportSnapshot(sessionId);
    if (!saved) throw new Error("Missing frozen report");
    const view = reportView(saved.bundle);
    expect(view.frozenEvidence[0]?.rawPayload).toMatchObject({ metrics });
    expect(view.frozenEvidence[1]?.rawPayload).toEqual(publiclyVisible.rawPayload);
    expect(JSON.stringify(view)).not.toContain("fixture-secret");
    const resumed = server.registerRun(sessionId);
    expect(
      (await call("get_evidence", { evidenceId: result.evidenceId, path: "metrics[0]" }, resumed))
        .data,
    ).toEqual(metrics[0]);
    expect((await call("get_evidence", { evidenceId: own.evidenceId }, foreign)).isError).toBe(
      true,
    );
    expect((await call("yahoo_ownership", { ticker: "BAD" })).isError).toBe(true);
    expect((await call("yahoo_ownership", { ticker: "RATE" })).isError).toBe(true);
    expect((await call("yahoo_ownership", { ticker: "EMPTY" })).isError).toBe(true);
    expect((await call("yahoo_profile", { ticker: "TARGET" }, brief)).isError).toBe(false);
    expect(
      (await call("yahoo_comps", { ticker: "TARGET", peers: ["LOW", "HIGH", "NEG"] }, brief))
        .isError,
    ).toBe(true);
    expect(JSON.stringify(repository.listEvidence(sessionId).map(evidenceView))).not.toContain(
      "fixture-secret",
    );
  } finally {
    await server.close();
    repository.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("preserves a major-holders-only snapshot and rejects empty, cancelled, and mismatched ownership", async () => {
  const client = {
    quoteSummary: async () => ({
      price: profile("AAPL", 20).price,
      majorHoldersBreakdown: { institutionsCount: 0 },
    }),
  };
  const data = await fetchYahooSummary("AAPL", "ownership", { client, now });
  expect(data.modules.majorHoldersBreakdown).toEqual({ institutionsCount: 0, reportDate: null });
  expect(data.coverage.missing).toContain("fundOwnership.ownershipList");
  await expect(fetchYahooSummary("MSFT", "ownership", { client, now })).rejects.toThrow("身份");
  await expect(
    fetchYahooSummary("AAPL", "ownership", { client, now, signal: AbortSignal.abort() }),
  ).rejects.toThrow("取消");
  await expect(
    fetchYahooSummary("AAPL", "ownership", {
      now,
      client: { quoteSummary: async () => ({ price: profile("AAPL", 20).price }) },
    }),
  ).rejects.toThrow("未返回有效");
});

it("rejects SDK-coercible garbage before normalization and preserves valid raw and epoch forms", async () => {
  const malformed = {
    price: { symbol: "AAPL", quoteType: "EQUITY", currency: "USD", regularMarketTime: 1797966000 },
    summaryDetail: { trailingPE: "123x" },
  };
  expect(() => validateRawYahooSummaryPayload(malformed, "profile")).toThrow(
    "summaryDetail.trailingPE",
  );
  const ownershipPayload = {
    price: { symbol: "AAPL", quoteType: "EQUITY", currency: "USD", regularMarketTime: 1797966000 },
    institutionOwnership: {
      ownershipList: [
        { reportDate: "2026-09-31", position: "12garbage", value: "900USD", pctHeld: 0.2 },
      ],
    },
    fundOwnership: {
      ownershipList: [
        {
          reportDate: { raw: 1790726400, fmt: "Sep 30, 2026" },
          position: 12,
          value: 900,
          pctHeld: { raw: 0.2, fmt: "20.00%" },
        },
      ],
    },
    insiderTransactions: {
      transactions: [{ startDate: "2026-09-30", shares: "25shares", value: 1 }],
    },
    majorHoldersBreakdown: {
      insidersPercentHeld: 12,
      institutionsPercentHeld: { raw: 0.8, fmt: "80.00%" },
      institutionsCount: 2,
    },
  };
  expect(() => validateRawYahooSummaryPayload(ownershipPayload, "ownership")).toThrow(
    "institutionOwnership.ownershipList[0].reportDate",
  );
  expect(() =>
    validateRawYahooSummaryPayload(
      {
        ...ownershipPayload,
        institutionOwnership: {
          ownershipList: [{ reportDate: 1790726400, position: 12, value: 900, pctHeld: 0.2 }],
        },
        majorHoldersBreakdown: {
          insidersPercentHeld: 0,
          institutionsPercentHeld: { raw: 0.8, fmt: "80.00%" },
          institutionsCount: 2,
        },
      },
      "ownership",
    ),
  ).toThrow("shares");
  const valid = {
    ...ownershipPayload,
    institutionOwnership: {
      ownershipList: [
        {
          reportDate: { raw: 1790726400, fmt: "2026-09-30" },
          position: { raw: 12, fmt: "12", longFmt: "12" },
          value: { raw: 0, fmt: null, longFmt: "0" },
          pctHeld: 0.2,
        },
      ],
    },
    insiderTransactions: {
      transactions: [{ startDate: { raw: 1790726400, fmt: "Sep 30, 2026" }, shares: 25, value: 1 }],
    },
    majorHoldersBreakdown: {
      insidersPercentHeld: 0.12,
      institutionsPercentHeld: { raw: 0.8, fmt: "80.00%" },
      institutionsCount: 2,
    },
  };
  expect(() => validateRawYahooSummaryPayload(valid, "ownership")).not.toThrow();
});

it("keeps source row indexes when invalid ownership rows are filtered", async () => {
  const client = {
    quoteSummary: async () => ({
      price: profile("AAPL", 20).price,
      institutionOwnership: {
        ownershipList: [
          {
            reportDate: "2026-09-30",
            position: 1,
            value: 1,
            pctHeld: 0.1,
          },
          { organization: "valid", reportDate: "2026-09-30", position: 2, value: 2, pctHeld: 0.2 },
        ],
      },
      fundOwnership: { ownershipList: [] },
      insiderTransactions: { transactions: [] },
      majorHoldersBreakdown: {
        insidersPercentHeld: 0,
        institutionsPercentHeld: 0.8,
        institutionsCount: 1,
      },
    }),
  };
  const result = await fetchYahooSummary("AAPL", "ownership", { client, now });
  expect(result.modules.institutionOwnership).toMatchObject({
    ownershipList: [
      { sourceIndex: 1, reportDate: "2026-09-30T00:00:00.000Z", organization: "valid" },
    ],
  });
  expect(result.coverage.missing).toContain("institutionOwnership.ownershipList[0].organization");
  expect(result.coverage.missing).not.toContain("institutionOwnership.ownershipList[1].reportDate");
});

it("rejects malformed raw quoteSummary fields through the real SDK and HTTP MCP", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "anchor-rp03d-sdk-"));
  const repository = new AnchorRepository(path.join(directory, "anchor.sqlite"));
  const sessionId = repository.createSession({ title: "sdk", preferredAgent: "agy" }).id;
  const originalFetch = globalThis.fetch;
  const fetchCalls: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    fetchCalls.push(url);
    if (url.includes("/v10/finance/quoteSummary/")) {
      const ticker = url.includes("/BADPE?") ? "BADPE" : "BADPOS";
      const payload =
        ticker === "BADPE"
          ? {
              price: {
                symbol: ticker,
                quoteType: "EQUITY",
                currency: "USD",
                regularMarketTime: 1797966000,
              },
              summaryDetail: { trailingPE: "123x" },
            }
          : {
              price: {
                symbol: ticker,
                quoteType: "EQUITY",
                currency: "USD",
                regularMarketTime: 1797966000,
              },
              institutionOwnership: {
                ownershipList: [
                  { reportDate: 1790726400, position: "12garbage", value: 900, pctHeld: 0.2 },
                ],
              },
            };
      return new Response(JSON.stringify({ quoteSummary: { result: [payload], error: null } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("getcrumb")) return new Response("fixture-crumb", { status: 200 });
    return new Response("fixture-cookie", {
      status: 200,
      headers: { "set-cookie": "A=B; Path=/" },
    });
  };
  const server = new AnchorMcpHttpServer({ repository });
  await server.listen();
  const run = server.registerRun(sessionId);
  let id = 0;
  const call = async (name: string, args: object) => {
    const response = await originalFetch(server.getEndpointUrl(run), {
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
    const result = (await response.json()).result;
    return { result, body: JSON.parse(result.content[0].text as string) };
  };
  try {
    const badPe = await call("yahoo_profile", { ticker: "BADPE" });
    expect(badPe.result.isError).toBe(true);
    expect(badPe.body.error).toContain("字段 summaryDetail.trailingPE");
    expect(repository.getEvidence(sessionId, badPe.body.evidenceId)?.rawPayload).toMatchObject({
      arguments: { invalidField: "summaryDetail.trailingPE" },
    });
    const badPosition = await call("yahoo_ownership", { ticker: "BADPOS" });
    expect(badPosition.result.isError).toBe(true);
    expect(badPosition.body.error).toContain("字段 institutionOwnership.ownershipList[0].position");
    expect(
      repository.getEvidence(sessionId, badPosition.body.evidenceId)?.rawPayload,
    ).toMatchObject({
      arguments: { invalidField: "institutionOwnership.ownershipList[0].position" },
    });
    expect(fetchCalls.some((url) => url.includes("getcrumb"))).toBe(true);
    expect(fetchCalls.some((url) => url.includes("/v10/finance/quoteSummary/"))).toBe(true);
  } finally {
    globalThis.fetch = originalFetch;
    await server.close();
    repository.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

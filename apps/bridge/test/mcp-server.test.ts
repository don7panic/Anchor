import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ClarificationSet, type EvidenceRecord, askUserRequestSchema } from "@anchor/shared";
import { describe, expect, it, vi } from "vitest";
import { CredentialsStore } from "../src/config/credentials.js";
import { AnchorRepository } from "../src/db/repository.js";
import { startAnchorBridge } from "../src/index.js";
import { FuyaoLifecycle } from "../src/mcp/fuyao-lifecycle.js";
import { LongportLifecycle } from "../src/mcp/longport-lifecycle.js";
import type { UpstreamMcpTool } from "../src/mcp/passthrough-proxy.js";
import { DataSourceError } from "../src/mcp/providers/data-source-error.js";
import type { EastmoneyFundFlowResult } from "../src/mcp/providers/eastmoney-fund-flow.js";
import type {
  EastmoneyAnnouncementsResult,
  EastmoneyFundamentalsResult,
} from "../src/mcp/providers/eastmoney-fundamentals.js";
import { ALL_MACRO_SERIES_IDS, MARKET_PRESET_NAMES } from "../src/mcp/providers/market-macro.js";
import {
  AnchorMcpHttpServer,
  MAX_MCP_PREVIEW_BYTES,
  normalizeAskUserArgs,
} from "../src/mcp/server.js";
import { RunManager } from "../src/orchestrator/run-manager.js";
import { AnchorHttpWsServer } from "../src/server/http-ws-server.js";

async function rpc(server: AnchorMcpHttpServer, runId: string, method: string, params: object) {
  const id = 1;
  const response = await fetch(server.getEndpointUrl(runId), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const body = (await response.json()) as {
    result?: { content?: Array<{ text?: string }>; isError?: boolean };
    error?: unknown;
  };
  const result = body.result ?? {};
  const text = result.content?.[0]?.text;
  return {
    status: response.status,
    result,
    error: body.error,
    payload: text ? (JSON.parse(text) as Record<string, unknown>) : undefined,
  };
}

async function toolNames(server: AnchorMcpHttpServer, runId: string): Promise<string[]> {
  const response = await rpc(server, runId, "tools/list", {});
  const result = response.result as { tools?: Array<{ name?: string }> };
  return (result.tools ?? []).flatMap((tool) => (tool.name ? [tool.name] : []));
}

function question() {
  return {
    id: "scope",
    prompt: "Choose scope",
    options: [
      { id: "us", label: "US" },
      { id: "hk", label: "HK" },
    ],
  };
}

function createServer(
  repository: AnchorRepository,
  onClarificationAsked?: (set: ClarificationSet) => void | Promise<void>,
) {
  return new AnchorMcpHttpServer({
    repository,
    now: () => "2026-12-21T20:00:00.000Z",
    onClarificationAsked,
  });
}

describe("ask_user MCP tool", () => {
  it("lists only on a main turn and persists a bounded clarification set", async () => {
    const repository = new AnchorRepository(":memory:");
    const sessionId = repository.createSession({ title: "Ask", preferredAgent: "agy" }).id;
    const observed: ClarificationSet[] = [];
    const server = createServer(repository, (set) => observed.push(set));
    await server.listen();
    try {
      const mainRun = server.registerRun(sessionId, { turnId: "turn-1" });
      const specialistRun = server.registerRun(sessionId, {
        turnId: "turn-2",
        specialistRole: "equity",
      });
      const terminalRun = server.registerRun(sessionId, {
        turnId: "turn-3",
        terminalNoTools: true,
      });
      const catalogRun = server.registerRun(sessionId, { catalogOnly: true });
      expect(await toolNames(server, mainRun)).toContain("ask_user");
      expect(await toolNames(server, specialistRun)).not.toContain("ask_user");
      expect(await toolNames(server, terminalRun)).not.toContain("ask_user");
      expect(await toolNames(server, catalogRun)).not.toContain("ask_user");

      const success = await rpc(server, mainRun, "tools/call", {
        name: "ask_user",
        arguments: { questions: [question()] },
      });
      expect(success.result.isError).toBeUndefined();
      expect(success.payload).toEqual({
        status: "CLARIFICATION_REQUIRED",
        turnId: "turn-1",
        questionCount: 1,
      });
      expect(observed).toHaveLength(1);
      expect(observed[0]).toMatchObject({
        sessionId,
        turnId: "turn-1",
        createdAt: "2026-12-21T20:00:00.000Z",
        expiresAt: "2026-12-21T20:30:00.000Z",
      });
      expect(repository.getClarificationSet(sessionId, "turn-1")?.questions).toMatchObject([
        question(),
      ]);

      const duplicate = await rpc(server, mainRun, "tools/call", {
        name: "ask_user",
        arguments: { questions: [question()] },
      });
      expect(duplicate.result.isError).toBe(true);
      expect(duplicate.payload?.code).toBe("CLARIFICATION_ALREADY_ASKED");

      const specialist = await rpc(server, specialistRun, "tools/call", {
        name: "ask_user",
        arguments: { questions: [question()] },
      });
      expect(specialist.result.isError).toBe(true);
      expect(specialist.payload?.code).toBe("TOOL_NOT_ALLOWED");
      const terminal = await rpc(server, terminalRun, "tools/call", {
        name: "ask_user",
        arguments: { questions: [question()] },
      });
      expect(terminal.result.isError).toBe(true);
      expect(terminal.payload?.code).toBe("TOOL_NOT_ALLOWED");
      const catalog = await rpc(server, catalogRun, "tools/call", {
        name: "ask_user",
        arguments: { questions: [question()] },
      });
      expect(catalog.result.isError).toBe(true);
      expect(catalog.payload?.code).toBe("TOOL_NOT_ALLOWED");
    } finally {
      await server.close();
      repository.close();
    }
  });

  it("rejects malformed questions and rolls back the guard when persistence or callback fails", async () => {
    const repository = new AnchorRepository(":memory:");
    const sessionId = repository.createSession({ title: "Ask", preferredAgent: "agy" }).id;
    const callback = vi.fn().mockRejectedValue(new Error("broadcast failed"));
    const server = createServer(repository, callback);
    await server.listen();
    try {
      const run = server.registerRun(sessionId, { turnId: "turn-1" });
      const invalid = await rpc(server, run, "tools/call", {
        name: "ask_user",
        arguments: {
          questions: [{ id: "scope", prompt: "x", options: [{ id: "only", label: "Only" }] }],
        },
      });
      expect(invalid.result.isError).toBe(true);
      expect(invalid.payload?.code).toBe("INVALID_ARGUMENTS");
      expect(repository.getClarificationSet(sessionId, "turn-1")).toBeNull();

      const failed = await rpc(server, run, "tools/call", {
        name: "ask_user",
        arguments: { questions: [question()] },
      });
      expect(failed.result.isError).toBe(true);
      expect(failed.payload?.code).toBe("CLARIFICATION_PERSISTENCE_FAILED");
      expect(callback).toHaveBeenCalledTimes(1);
      expect(repository.getClarificationSet(sessionId, "turn-1")).not.toBeNull();

      callback.mockResolvedValue(undefined);
      const retry = await rpc(server, run, "tools/call", {
        name: "ask_user",
        arguments: { questions: [question()] },
      });
      expect(retry.result.isError).toBeUndefined();
      expect(retry.payload?.status).toBe("CLARIFICATION_REQUIRED");
    } finally {
      await server.close();
      repository.close();
    }
  });

  it("hides and rejects ask_user when allowClarification is false", async () => {
    const repository = new AnchorRepository(":memory:");
    const sessionId = repository.createSession({ title: "Resume", preferredAgent: "codex" }).id;
    const server = createServer(repository);
    await server.listen();
    try {
      const resumedRun = server.registerRun(sessionId, {
        turnId: "turn-resumed",
        allowClarification: false,
      });
      expect(await toolNames(server, resumedRun)).not.toContain("ask_user");

      const denied = await rpc(server, resumedRun, "tools/call", {
        name: "ask_user",
        arguments: { questions: [question()] },
      });
      expect(denied.result.isError).toBe(true);
      expect(denied.payload?.code).toBe("TOOL_NOT_ALLOWED");
    } finally {
      await server.close();
      repository.close();
    }
  });

  it("normalizes common LLM ask_user argument shapes while preserving strict schema bounds", () => {
    const normalized = normalizeAskUserArgs({
      reason: "need ticker and horizon",
      questions: [
        {
          question: "您希望分析哪只股票？",
          type: "single",
          options: ["AAPL", "NVDA", "其他标的"],
        },
        {
          id: "Q2",
          text: "您的投资周期偏好？",
          options: [
            { value: "短期（3个月内）", description: "侧重技术面与催化剂" },
            { title: "中长期（1-3年）", description: "侧重基本面与估值" },
            { text: "自定义周期", extraHint: "可手动输入" },
          ],
        },
        {
          id: "1",
          title: "您的风险偏好？",
          options: [
            { id: "CONSERVATIVE", label: "稳健型", custom: false },
            { id: "balanced", label: "平衡型" },
            { label: "Other / Custom" },
          ],
          allowCustom: true,
        },
      ],
    });

    const parsed = askUserRequestSchema.safeParse(normalized);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;

    expect(parsed.data.questions).toEqual([
      {
        id: "q1",
        prompt: "您希望分析哪只股票？",
        options: [
          { id: "opt_1", label: "AAPL", custom: false },
          { id: "opt_2", label: "NVDA", custom: false },
          { id: "opt_3", label: "其他标的", custom: true },
        ],
        allowCustom: false,
      },
      {
        id: "q2",
        prompt: "您的投资周期偏好？",
        options: [
          { id: "opt_1", label: "短期（3个月内）", custom: false },
          { id: "opt_2", label: "中长期（1-3年）", custom: false },
          { id: "opt_3", label: "自定义周期", custom: true },
        ],
        allowCustom: false,
      },
      {
        id: "q3",
        prompt: "您的风险偏好？",
        options: [
          { id: "conservative", label: "稳健型", custom: false },
          { id: "balanced", label: "平衡型", custom: false },
          { id: "opt_3", label: "Other / Custom", custom: true },
        ],
        allowCustom: true,
      },
    ]);

    // Security & length/count bounds remain strictly enforced
    expect(askUserRequestSchema.safeParse(normalizeAskUserArgs({ questions: [] })).success).toBe(
      false,
    );
    expect(
      askUserRequestSchema.safeParse(
        normalizeAskUserArgs({
          questions: [
            { question: "Q1", options: ["A", "B"] },
            { question: "Q2", options: ["A", "B"] },
            { question: "Q3", options: ["A", "B"] },
            { question: "Q4", options: ["A", "B"] },
          ],
        }),
      ).success,
    ).toBe(false);
    expect(
      askUserRequestSchema.safeParse(
        normalizeAskUserArgs({
          questions: [{ question: "Q1", options: ["OnlyOne"] }],
        }),
      ).success,
    ).toBe(false);
    expect(
      askUserRequestSchema.safeParse(
        normalizeAskUserArgs({
          questions: [{ question: "Q1", options: ["A", "B", "C", "D", "E"] }],
        }),
      ).success,
    ).toBe(false);
    expect(
      askUserRequestSchema.safeParse(
        normalizeAskUserArgs({
          questions: [{ question: "   ", options: ["A", "B"] }],
        }),
      ).success,
    ).toBe(false);
    expect(
      askUserRequestSchema.safeParse(
        normalizeAskUserArgs({
          questions: [{ question: "a".repeat(1001), options: ["A", "B"] }],
        }),
      ).success,
    ).toBe(false);
    expect(
      askUserRequestSchema.safeParse(
        normalizeAskUserArgs({
          questions: [{ question: "Q1", options: ["a".repeat(161), "B"] }],
        }),
      ).success,
    ).toBe(false);
  });

  it("accepts normalized ask_user calls over MCP and returns field details + Chinese example on failure", async () => {
    const repository = new AnchorRepository(":memory:");
    const sessionId = repository.createSession({
      title: "Ask Normalize",
      preferredAgent: "codex",
    }).id;
    const observed: ClarificationSet[] = [];
    const server = createServer(repository, (set) => observed.push(set));
    await server.listen();
    try {
      const run = server.registerRun(sessionId, { turnId: "turn-norm" });

      const invalid = await rpc(server, run, "tools/call", {
        name: "ask_user",
        arguments: {
          questions: [{ question: "您希望分析哪只股票？", options: ["AAPL"] }],
        },
      });
      expect(invalid.result.isError).toBe(true);
      expect(invalid.payload?.code).toBe("INVALID_ARGUMENTS");
      expect(String(invalid.payload?.error ?? "")).toContain("questions.0.options");
      expect(String(invalid.payload?.error ?? "")).toContain("您希望分析哪只股票？");
      expect(String(invalid.payload?.error ?? "")).toContain('"custom":true');

      const success = await rpc(server, run, "tools/call", {
        name: "ask_user",
        arguments: {
          questions: [
            {
              question: "您希望分析哪只股票？",
              options: [
                { label: "AAPL", description: "苹果公司" },
                { value: "NVDA", description: "英伟达" },
                "其他标的",
              ],
            },
          ],
        },
      });
      expect(success.result.isError).toBeUndefined();
      expect(success.payload).toEqual({
        status: "CLARIFICATION_REQUIRED",
        turnId: "turn-norm",
        questionCount: 1,
      });
      expect(observed).toHaveLength(1);
      expect(observed[0]?.questions).toEqual([
        {
          id: "q1",
          prompt: "您希望分析哪只股票？",
          options: [
            { id: "opt_1", label: "AAPL", custom: false },
            { id: "opt_2", label: "NVDA", custom: false },
            { id: "opt_3", label: "其他标的", custom: true },
          ],
          allowCustom: false,
        },
      ]);
    } finally {
      await server.close();
      repository.close();
    }
  });
});

describe("TC-DATE-01..02 & MCP FRED/Yahoo catalog sync", () => {
  it("TC-DATE-01 & TC-DATE-02: screen accepts valid ISO dates and rejects malformed or invalid Gregorian dates", async () => {
    const repository = new AnchorRepository(":memory:");
    const sessionId = repository.createSession({ title: "Screen", preferredAgent: "codex" }).id;
    const stmtEvidence = repository.recordEvidence({
      sessionId,
      kind: "data",
      source: "longport:statements",
      title: "AAPL Annual Statements",
      asOf: "2026-12-21T20:00:00.000Z",
      summary: "AAPL annual revenue",
      rawPayload: {
        cik: "0000320193",
        ticker: "AAPL",
        periodType: "annual",
        periods: [
          {
            start: "2025-01-01",
            end: "2025-12-31",
            fiscalPeriod: "FY",
            currency: "USD",
            metrics: {
              revenue: {
                value: 400_000_000_000,
                unit: "USD",
                sources: [{ accession: "0000320193-26-000001" }],
              },
            },
          },
          {
            start: "2024-01-01",
            end: "2024-12-31",
            fiscalPeriod: "FY",
            currency: "USD",
            metrics: {
              revenue: {
                value: 380_000_000_000,
                unit: "USD",
                sources: [{ accession: "0000320193-25-000001" }],
              },
            },
          },
        ],
      },
    });
    const server = createServer(repository);
    await server.listen();
    try {
      const runId = server.registerRun(sessionId, { turnId: "turn-screen" });

      // TC-DATE-01: valid periodEnd and priorPeriodEnd enter screening logic cleanly
      const valid = await rpc(server, runId, "tools/call", {
        name: "screen",
        arguments: {
          evidenceIds: [stmtEvidence.evidenceId],
          metric: "revenue",
          periodEnd: "2025-12-31",
          priorPeriodEnd: "2024-12-31",
        },
      });
      expect(valid.result.isError).toBeUndefined();
      expect(valid.payload?.evidenceId).toMatch(/^ev_[0-9a-f]{8}$/);

      // TC-DATE-02: malformed or impossible Gregorian dates are rejected
      for (const badDate of ["2025/12/31", "2025-1-1", "2025-02-30", "2025-13-01"]) {
        const invalid = await rpc(server, runId, "tools/call", {
          name: "screen",
          arguments: {
            evidenceIds: [stmtEvidence.evidenceId],
            metric: "revenue",
            periodEnd: badDate,
          },
        });
        expect(invalid.result.isError).toBe(true);
        expect(invalid.payload?.code).toBe("INVALID_ARGUMENTS");
      }
    } finally {
      await server.close();
      repository.close();
    }
  });

  it("exposes synced ALL_MACRO_SERIES_IDS and MARKET_PRESET_NAMES in tools/list and validates FRED/preset calls", async () => {
    const repository = new AnchorRepository(":memory:");
    const sessionId = repository.createSession({ title: "MacroSync", preferredAgent: "codex" }).id;
    const macroProvider = vi.fn().mockResolvedValue({
      seriesId: "T10Y2Y",
      title: "10-Year Minus 2-Year Treasury Spread",
      source: "FRED",
      frequency: "daily",
      unit: "percent",
      periods: [
        {
          period: "2026-12-23",
          date: "2026-12-23",
          value: 0.35,
          observationAt: "2026-12-23T00:00:00.000Z",
          releaseAt: null,
        },
      ],
      coverage: { requested: 60, returned: 1, missingPeriods: [], releaseTimeKnown: false },
      sourceUrl: "https://fred.stlouisfed.org/graph/fredgraph.csv?id=T10Y2Y",
      asOf: "2026-12-24T00:00:00.000Z",
    });
    const marketProvider = vi.fn().mockResolvedValue({
      view: "preset",
      sampleScope: {
        kind: "vix_term_structure",
        requested: ["^VIX9D", "^VIX", "^VIX3M", "^VIX6M", "^VIX1Y"],
        returned: 2,
        limit: 25,
      },
      observedAt: "2026-12-24T00:00:00.000Z",
      rows: [
        {
          symbol: "^VIX",
          price: 15,
          currency: "USD",
          changePercent: -1.2,
          marketCap: null,
          observedAt: "2026-12-24T00:00:00.000Z",
        },
        {
          symbol: "^VIX3M",
          price: 18,
          currency: "USD",
          changePercent: -0.5,
          marketCap: null,
          observedAt: "2026-12-24T00:00:00.000Z",
        },
      ],
      coverage: {
        fields: ["symbol", "price", "currency", "changePercent", "observedAt"],
        missingSymbols: [],
        complete: false,
      },
      sourceUrl: "https://finance.yahoo.com/markets/",
      asOf: "2026-12-24T00:00:00.000Z",
      termStructure: {
        regime: "contango",
        frontSymbol: "^VIX",
        backSymbol: "^VIX3M",
        frontValue: 15,
        backValue: 18,
        spread: 3,
        slopePct: 20,
        points: [
          { symbol: "^VIX9D", tenorDays: 9, value: null },
          { symbol: "^VIX", tenorDays: 30, value: 15 },
          { symbol: "^VIX3M", tenorDays: 90, value: 18 },
          { symbol: "^VIX6M", tenorDays: 180, value: null },
          { symbol: "^VIX1Y", tenorDays: 365, value: null },
        ],
      },
    });
    const server = new AnchorMcpHttpServer({
      repository,
      now: () => "2026-12-24T00:00:00.000Z",
      providers: {
        macroSeries: macroProvider,
        marketView: marketProvider,
      },
    });
    await server.listen();
    try {
      const runId = server.registerRun(sessionId, { turnId: "turn-sync" });
      const listed = await rpc(server, runId, "tools/list", {});
      const tools = (
        listed.result as {
          tools?: Array<{
            name?: string;
            inputSchema?: { properties?: Record<string, { enum?: string[] }> };
          }>;
        }
      ).tools;

      const macroTool = tools?.find((t) => t.name === "macro_series");
      expect(macroTool?.inputSchema?.properties?.seriesId?.enum).toEqual([...ALL_MACRO_SERIES_IDS]);

      const marketsTool = tools?.find((t) => t.name === "markets");
      expect(marketsTool?.inputSchema?.properties?.preset?.enum).toEqual([...MARKET_PRESET_NAMES]);

      // Valid FRED series call
      const fredCall = await rpc(server, runId, "tools/call", {
        name: "macro_series",
        arguments: { seriesId: "T10Y2Y" },
      });
      expect(fredCall.result.isError).toBeUndefined();
      expect(macroProvider).toHaveBeenCalledTimes(1);

      // Non-whitelisted seriesId is rejected without calling provider
      const badFred = await rpc(server, runId, "tools/call", {
        name: "macro_series",
        arguments: { seriesId: "../etc/passwd" },
      });
      expect(badFred.result.isError).toBe(true);
      expect(badFred.payload?.code).toBe("INVALID_ARGUMENTS");
      expect(macroProvider).toHaveBeenCalledTimes(1);

      // New Yahoo market preset call
      const vixCall = await rpc(server, runId, "tools/call", {
        name: "markets",
        arguments: { preset: "vix_term_structure" },
      });
      expect(vixCall.result.isError).toBeUndefined();
      expect(marketProvider).toHaveBeenCalledWith(
        expect.objectContaining({ preset: "vix_term_structure" }),
      );
    } finally {
      await server.close();
      repository.close();
    }
  });
});

function buildAdjustedHistoryFixture(opts: {
  provider: "tencent" | "okx" | "yahoo";
  ticker: string;
  upstreamSymbol?: string;
  currency: "CNY" | "USDT" | "USD";
  perYear: 252 | 365;
  exchangeTimezone: string;
  instrumentType: "EQUITY" | "CRYPTOCURRENCY";
  sourceUrl: string;
  closes: number[];
}) {
  const dates = ["2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14"];
  const status: Array<"final" | "provisional"> = [
    "final",
    "final",
    "final",
    "final",
    "provisional",
  ];
  const opens = opts.closes.map((c) => c * 0.99);
  const highs = opts.closes.map((c) => c * 1.01);
  const lows = opts.closes.map((c) => c * 0.98);
  const volumes = opts.closes.map(() => 1_000_000);
  return {
    provider: opts.provider,
    ticker: opts.ticker,
    ...(opts.upstreamSymbol ? { upstreamSymbol: opts.upstreamSymbol } : {}),
    range: "1mo" as const,
    interval: "1d" as const,
    currency: opts.currency,
    dates,
    closes: opts.closes,
    opens,
    highs,
    lows,
    volumes,
    perYear: opts.perYear,
    priceBasis: "provider_close" as const,
    volumeUnit: "shares" as const,
    exchangeTimezone: opts.exchangeTimezone,
    marketDate: dates.at(-1) ?? null,
    instrumentType: opts.instrumentType,
    status,
    adjusted: {
      ticker: opts.ticker,
      currency: opts.currency,
      interval: "1d" as const,
      perYear: opts.perYear,
      priceBasis: "split_dividend_adjusted" as const,
      exchangeTimezone: opts.exchangeTimezone,
      marketDate: dates.at(-1) ?? null,
      instrumentType: opts.instrumentType,
      dates,
      closes: opts.closes,
      opens,
      highs,
      lows,
      status,
      coverage: {
        complete: null,
        missingAdjustedDates: [],
        excludedDates: [],
        missingObservationDates: [],
        possibleGapDates: [],
      },
    },
    marketTimeKnown: true,
    marketSymbolKnown: true,
    asOf: "2026-12-14T21:00:00.000Z",
    sourceUrl: opts.sourceUrl,
  };
}

describe("multi-source market routing, quant price-inputs, and eastmoney_fund_flow (EV-01~03, EV-05)", () => {
  it("EV-01: routes tencent & okx price histories and computes quant_risk with accurate priceInputs", async () => {
    const repository = new AnchorRepository(":memory:");
    const sessionId = repository.createSession({
      title: "Multi-source",
      preferredAgent: "codex",
    }).id;
    const tencentHistory = buildAdjustedHistoryFixture({
      provider: "tencent",
      ticker: "600519.SS",
      upstreamSymbol: "sh600519",
      currency: "CNY",
      perYear: 252,
      exchangeTimezone: "Asia/Shanghai",
      instrumentType: "EQUITY",
      sourceUrl: "https://gu.qq.com/sh600519",
      closes: [1500, 1515, 1510, 1530, 1545],
    });
    const okxHistory = {
      ...buildAdjustedHistoryFixture({
        provider: "okx",
        ticker: "BTC-USD",
        upstreamSymbol: "BTC-USDT",
        currency: "USDT",
        perYear: 365,
        exchangeTimezone: "UTC",
        instrumentType: "CRYPTOCURRENCY",
        sourceUrl: "https://www.okx.com/trade-spot/btc-usdt",
        closes: [90000, 91000, 90500, 92000, 93500],
      }),
      cutoffClosed: true,
    };

    const server = new AnchorMcpHttpServer({
      repository,
      now: () => "2026-12-15T00:00:00.000Z",
      providers: {
        marketRouter: {
          fetchTencentPriceHistory: vi.fn(async () => tencentHistory),
          fetchOkxPriceHistory: vi.fn(async () => okxHistory),
        },
      },
    });
    await server.listen();
    try {
      const runId = server.registerRun(sessionId, { turnId: "turn-ev01" });

      // Tencent A-share history -> quant_risk
      const cnHist = await rpc(server, runId, "tools/call", {
        name: "yahoo_price_history",
        arguments: { ticker: "600519.SH", range: "1mo", interval: "1d" },
      });
      expect(cnHist.result.isError).toBeUndefined();
      const cnEvidenceId = cnHist.payload?.evidenceId as string;
      expect(cnEvidenceId).toMatch(/^ev_[0-9a-f]{8}$/);
      expect(cnHist.payload?.source).toBe("tencent:price_history");
      expect(repository.getEvidence(sessionId, cnEvidenceId)?.url).toBe(
        "https://gu.qq.com/sh600519",
      );

      const cnRisk = await rpc(server, runId, "tools/call", {
        name: "quant_risk",
        arguments: { series: { ref: cnEvidenceId, path: "adjusted" } },
      });
      expect(cnRisk.result.isError).toBeUndefined();
      const cnRiskRecord = repository.getEvidence(sessionId, cnRisk.payload?.evidenceId as string);
      const cnPriceInputs = (
        cnRiskRecord?.rawPayload as { priceInputs?: Array<Record<string, unknown>> }
      )?.priceInputs;
      expect(cnPriceInputs?.[0]).toMatchObject({
        evidenceId: cnEvidenceId,
        currency: "CNY",
        priceBasis: "split_dividend_adjusted",
      });

      // OKX crypto history -> quant_risk
      const cryptoHist = await rpc(server, runId, "tools/call", {
        name: "yahoo_price_history",
        arguments: { ticker: "BTC-USD", range: "1mo", interval: "1d" },
      });
      expect(cryptoHist.result.isError).toBeUndefined();
      const cryptoEvidenceId = cryptoHist.payload?.evidenceId as string;
      expect(cryptoHist.payload?.source).toBe("okx:price_history");

      const cryptoRisk = await rpc(server, runId, "tools/call", {
        name: "quant_risk",
        arguments: { series: { ref: cryptoEvidenceId, path: "adjusted" } },
      });
      expect(cryptoRisk.result.isError).toBeUndefined();
      const cryptoRiskRecord = repository.getEvidence(
        sessionId,
        cryptoRisk.payload?.evidenceId as string,
      );
      const cryptoPriceInputs = (
        cryptoRiskRecord?.rawPayload as { priceInputs?: Array<Record<string, unknown>> }
      )?.priceInputs;
      expect(cryptoPriceInputs?.[0]).toMatchObject({
        evidenceId: cryptoEvidenceId,
        currency: "USDT",
        perYear: 365,
        priceBasis: "split_dividend_adjusted",
      });
    } finally {
      await server.close();
      repository.close();
    }
  });

  it("EV-02: rejects sina:price_history (unadjusted) in quant_risk", async () => {
    const repository = new AnchorRepository(":memory:");
    const sessionId = repository.createSession({
      title: "Sina unadjusted",
      preferredAgent: "codex",
    }).id;

    const sinaHistory = {
      provider: "sina" as const,
      ticker: "AAPL",
      upstreamSymbol: "AAPL",
      range: "1mo" as const,
      interval: "1d" as const,
      currency: "USD" as const,
      dates: ["2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14"],
      closes: [230, 232, 231, 235, 238],
      opens: [229, 231, 230, 234, 236],
      highs: [231, 233, 232, 236, 239],
      lows: [228, 230, 229, 233, 235],
      volumes: [30_000_000, 31_000_000, 29_000_000, 32_000_000, 33_000_000],
      perYear: 252,
      priceBasis: "unadjusted" as const,
      volumeUnit: "shares" as const,
      exchangeTimezone: "America/New_York",
      marketDate: "2026-12-14",
      cutoffDate: "2026-12-14",
      cutoffClosed: true,
      instrumentType: "EQUITY" as const,
      status: ["final", "final", "final", "final", "provisional"] as Array<"final" | "provisional">,
      adjusted: undefined,
      marketTimeKnown: true,
      marketSymbolKnown: true,
      asOf: "2026-12-14T21:00:00.000Z",
      sourceUrl: "https://stock.finance.sina.com.cn/usstock/quotes/AAPL.html",
    };

    const server = new AnchorMcpHttpServer({
      repository,
      now: () => "2026-12-15T00:00:00.000Z",
      providers: {
        marketRouter: {
          fetchYahooPriceHistory: vi.fn(async () => {
            throw new DataSourceError({
              source: "yahoo:price_history",
              message: "Yahoo 429",
              guidance: "retry",
              status: 429,
            });
          }),
          fetchSinaUsPriceHistory: vi.fn(async () => sinaHistory),
        },
      },
    });
    await server.listen();
    try {
      const runId = server.registerRun(sessionId, { turnId: "turn-ev02" });
      const histCall = await rpc(server, runId, "tools/call", {
        name: "yahoo_price_history",
        arguments: { ticker: "AAPL", range: "1mo", interval: "1d" },
      });
      expect(histCall.result.isError).toBeUndefined();
      expect(histCall.payload?.source).toBe("sina:price_history");
      const sinaEvidenceId = histCall.payload?.evidenceId as string;

      const riskCall = await rpc(server, runId, "tools/call", {
        name: "quant_risk",
        arguments: { series: { ref: sinaEvidenceId } },
      });
      expect(riskCall.result.isError).toBe(true);
      expect(String(riskCall.payload?.error ?? "")).toMatch(/unadjusted/i);
    } finally {
      await server.close();
      repository.close();
    }
  });

  it("EV-03: rejects mixing okx:price_history (USDT) and yahoo:price_history (USD) in quant_portfolio_risk", async () => {
    const repository = new AnchorRepository(":memory:");
    const sessionId = repository.createSession({
      title: "Currency conflict",
      preferredAgent: "codex",
    }).id;

    const okxHistory = {
      ...buildAdjustedHistoryFixture({
        provider: "okx",
        ticker: "BTC-USD",
        upstreamSymbol: "BTC-USDT",
        currency: "USDT",
        perYear: 365,
        exchangeTimezone: "UTC",
        instrumentType: "CRYPTOCURRENCY",
        sourceUrl: "https://www.okx.com/trade-spot/btc-usdt",
        closes: [90000, 91000, 90500, 92000, 93500],
      }),
      cutoffClosed: true,
    };
    const yahooCryptoHistory = buildAdjustedHistoryFixture({
      provider: "yahoo",
      ticker: "ETH-USD",
      currency: "USD",
      perYear: 365,
      exchangeTimezone: "UTC",
      instrumentType: "CRYPTOCURRENCY",
      sourceUrl: "https://finance.yahoo.com/quote/ETH-USD",
      closes: [3200, 3250, 3210, 3300, 3350],
    });

    const server = new AnchorMcpHttpServer({
      repository,
      now: () => "2026-12-15T00:00:00.000Z",
      providers: {
        marketRouter: {
          fetchOkxPriceHistory: vi.fn(async () => okxHistory),
          fetchYahooPriceHistory: vi.fn(async () => yahooCryptoHistory),
        },
      },
    });
    await server.listen();
    try {
      const runId = server.registerRun(sessionId, { turnId: "turn-ev03" });
      const btc = await rpc(server, runId, "tools/call", {
        name: "yahoo_price_history",
        arguments: { ticker: "BTC-USD", source: "okx" },
      });
      const eth = await rpc(server, runId, "tools/call", {
        name: "yahoo_price_history",
        arguments: { ticker: "ETH-USD", source: "yahoo" },
      });

      const portfolio = await rpc(server, runId, "tools/call", {
        name: "quant_portfolio_risk",
        arguments: {
          holdings: [
            {
              ticker: "BTC-USD",
              weight: 0.5,
              series: { ref: btc.payload?.evidenceId as string, path: "adjusted" },
            },
            {
              ticker: "ETH-USD",
              weight: 0.5,
              series: { ref: eth.payload?.evidenceId as string, path: "adjusted" },
            },
          ],
        },
      });
      expect(portfolio.result.isError).toBe(true);
      expect(String(portfolio.payload?.error ?? "")).toMatch(/currency/i);
    } finally {
      await server.close();
      repository.close();
    }
  });

  it("EV-05: registers eastmoney_fund_flow, persists bounded evidence, and records DataGap on empty/error", async () => {
    const repository = new AnchorRepository(":memory:");
    const sessionId = repository.createSession({ title: "Fund flow", preferredAgent: "codex" }).id;

    const validFlow: EastmoneyFundFlowResult = {
      provider: "eastmoney",
      ticker: "600519.SS",
      secid: "1.600519",
      name: "贵州茅台",
      currency: "CNY",
      period: "daily",
      days: 2,
      rows: [
        {
          time: "2026-12-18",
          mainNetInflow: 120_000_000,
          smallNetInflow: -40_000_000,
          mediumNetInflow: -30_000_000,
          largeNetInflow: 50_000_000,
          superLargeNetInflow: 70_000_000,
          mainNetInflowPct: 3.5,
          smallNetInflowPct: -1.1,
          mediumNetInflowPct: -0.9,
          largeNetInflowPct: 1.5,
          superLargeNetInflowPct: 2.0,
          close: 1500,
          changePct: 1.2,
        },
      ],
      summary: {
        pointCount: 1,
        totalMainNetInflow: 120_000_000,
        totalSmallNetInflow: -40_000_000,
        totalMediumNetInflow: -30_000_000,
        totalLargeNetInflow: 50_000_000,
        totalSuperLargeNetInflow: 70_000_000,
        latestMainNetInflow: 120_000_000,
        latestTime: "2026-12-18",
        averageMainNetInflow: 120_000_000,
        positiveMainDays: 1,
        negativeMainDays: 0,
      },
      asOf: "2026-12-18T07:00:00.000Z",
      sourceUrl: "https://data.eastmoney.com/zjlx/600519.html",
      coverage: {
        source: "eastmoney:fund_flow",
        requestedDays: 2,
        returnedPoints: 1,
        droppedMalformedRows: 0,
        empty: false,
        gapReason: null,
      },
    };

    const emptyFlow: EastmoneyFundFlowResult = {
      ...validFlow,
      ticker: "000001.SZ",
      secid: "0.000001",
      rows: [],
      summary: {
        ...validFlow.summary,
        pointCount: 0,
        totalMainNetInflow: 0,
        latestMainNetInflow: null,
        latestTime: null,
        averageMainNetInflow: null,
        positiveMainDays: 0,
      },
      coverage: {
        source: "eastmoney:fund_flow",
        requestedDays: 2,
        returnedPoints: 0,
        droppedMalformedRows: 0,
        empty: true,
        gapReason: "empty_klines",
      },
    };

    const fundFlowProvider = vi.fn(async (opts: { ticker: string }) => {
      if (opts.ticker === "600519.SH") return validFlow;
      if (opts.ticker === "000001.SZ") return emptyFlow;
      throw new DataSourceError({
        source: "eastmoney:fund_flow",
        message: "Eastmoney fund flow rejected request with rc=102.",
        guidance: "风控拒绝",
      });
    });

    const server = new AnchorMcpHttpServer({
      repository,
      now: () => "2026-12-19T00:00:00.000Z",
      providers: {
        eastmoneyFundFlow: fundFlowProvider,
        marketRouter: {
          searchEastmoneySymbols: vi.fn(async () => [
            { symbol: "600519.SS", name: "贵州茅台", exchange: "SSE" },
          ]),
        },
      },
    });
    await server.listen();
    try {
      const runId = server.registerRun(sessionId, { turnId: "turn-ev05" });
      expect(await toolNames(server, runId)).toContain("eastmoney_fund_flow");

      // Success case
      const ok = await rpc(server, runId, "tools/call", {
        name: "eastmoney_fund_flow",
        arguments: { ticker: "600519.SH", period: "daily", days: 2 },
      });
      expect(ok.result.isError).toBeUndefined();
      expect(ok.payload?.evidenceId).toMatch(/^ev_[0-9a-f]{8}$/);
      expect(ok.payload?.source).toBe("eastmoney:fund_flow");
      expect(Buffer.byteLength(ok.result.content?.[0]?.text ?? "", "utf8")).toBeLessThanOrEqual(
        MAX_MCP_PREVIEW_BYTES,
      );
      const saved = repository.getEvidence(sessionId, ok.payload?.evidenceId as string);
      expect(saved?.kind).toBe("data");
      expect(saved?.url).toBe("https://data.eastmoney.com/zjlx/600519.html");

      // Empty result -> DataGapRecord
      const empty = await rpc(server, runId, "tools/call", {
        name: "eastmoney_fund_flow",
        arguments: { ticker: "000001.SZ", period: "daily", days: 2 },
      });
      expect(empty.result.isError).toBe(true);
      expect(empty.payload?.kind).toBe("data_gap");
      expect(empty.payload?.source).toBe("eastmoney:fund_flow");

      // Upstream error -> DataGapRecord
      const err = await rpc(server, runId, "tools/call", {
        name: "eastmoney_fund_flow",
        arguments: { ticker: "0700.HK" },
      });
      expect(err.result.isError).toBe(true);
      expect(err.payload?.kind).toBe("data_gap");
      expect(err.payload?.source).toBe("eastmoney:fund_flow");

      // yahoo_find_instrument routes Chinese query to eastmoney:find_instrument
      const search = await rpc(server, runId, "tools/call", {
        name: "yahoo_find_instrument",
        arguments: { query: "茅台" },
      });
      expect(search.result.isError).toBeUndefined();
      expect(search.payload?.source).toBe("eastmoney:find_instrument");
      expect(search.payload?.url).toBe("https://quote.eastmoney.com/center/");
    } finally {
      await server.close();
      repository.close();
    }
  });
});

function buildFundamentalsFixture(
  overrides: Partial<EastmoneyFundamentalsResult> = {},
): EastmoneyFundamentalsResult {
  return {
    provider: "eastmoney",
    market: "a_share",
    ticker: "600519.SS",
    securityCode: "600519",
    name: "贵州茅台",
    reportingCurrency: "CNY",
    valuationCurrency: "CNY",
    periods: [
      {
        reportDate: "2026-09-30",
        reportType: "三季报",
        noticeDate: "2026-10-25",
        revenue: 120_000_000_000,
        revenueYoY: 15.2,
        netProfit: 60_000_000_000,
        netProfitYoY: 14.8,
        deductedNetProfit: 59_500_000_000,
        deductedNetProfitYoY: 14.5,
        epsBasic: 47.76,
        epsDiluted: 47.76,
        epsDeducted: 47.36,
        bvps: 182.5,
        ocfPerShare: 41.2,
        capitalReservePerShare: 1.1,
        undistributedProfitPerShare: 155.3,
        roeWeighted: 26.4,
        roeDiluted: 25.9,
        roa: 20.1,
        grossMargin: 91.5,
        netMargin: 52.3,
        debtToAssetRatio: 19.2,
        currentRatio: 4.5,
        quickRatio: 3.6,
        equityMultiplier: 1.24,
        operatingCashFlowToRevenue: 0.43,
        operatingCashFlowToNetProfit: 0.86,
        inventoryTurnoverDays: 820,
        receivablesTurnoverDays: 0.2,
      },
    ],
    forecasts: [
      {
        reportDate: "2026-12-31",
        noticeDate: "2026-12-20",
        metricName: "归属于上市公司股东的净利润",
        forecastType: "预增",
        lowerAmount: 85_000_000_000,
        upperAmount: 87_000_000_000,
        lowerChangePct: 14,
        upperChangePct: 16,
        summary: "预计2026年净利润同比增长约15%。",
      },
    ],
    asOf: "2026-12-21T08:00:00.000Z",
    sourceUrl: "https://data.eastmoney.com/bbsj/yjbb/600519.html",
    coverage: {
      source: "eastmoney:fundamentals",
      requestedPeriods: 6,
      returnedPeriods: 1,
      returnedForecasts: 1,
      droppedMalformedRows: 0,
      empty: false,
      gaps: [],
    },
    ...overrides,
  };
}

function buildAnnouncementsFixture(
  overrides: Partial<EastmoneyAnnouncementsResult> = {},
): EastmoneyAnnouncementsResult {
  return {
    provider: "eastmoney",
    market: "a_share",
    ticker: "600519.SS",
    securityCode: "600519",
    category: "all",
    page: 1,
    limit: 10,
    totalHits: 1,
    items: [
      {
        artCode: "AN202612201234567890",
        title: "贵州茅台关于2026年度利润分配方案的公告",
        noticeDate: "2026-12-20",
        publishedAt: "2026-12-20 18:30:00",
        categories: ["定期报告", "利润分配"],
        url: "https://data.eastmoney.com/notices/detail/600519/AN202612201234567890.html",
      },
    ],
    asOf: "2026-12-21T08:00:00.000Z",
    sourceUrl: "https://data.eastmoney.com/notices/stock/600519.html",
    coverage: {
      source: "eastmoney:announcements",
      requestedLimit: 10,
      requestedPage: 1,
      returnedItems: 1,
      droppedMalformedRows: 0,
      empty: false,
      gaps: ["full_text_unavailable"],
    },
    ...overrides,
  };
}

function createMockFuyaoMcpFetch(options: {
  tools: UpstreamMcpTool[];
  onCallTool?: (name: string, args: Record<string, unknown> | undefined) => unknown;
  onRequest?: (url: string, init: RequestInit | undefined) => void;
}): typeof fetch {
  return vi.fn(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    options.onRequest?.(url, init);
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    if (init?.method === "GET") return new Response(null, { status: 405 });

    const body = JSON.parse(String(init?.body ?? "{}")) as {
      id?: string | number;
      method?: string;
      params?: Record<string, unknown>;
    };

    if (body.method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }

    let result: unknown = {};
    if (body.method === "initialize") {
      result = {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "mock-fuyao-mcp", version: "0.1.0" },
      };
    } else if (body.method === "tools/list") {
      result = { tools: options.tools };
    } else if (body.method === "tools/call") {
      const params = body.params as { name: string; arguments?: Record<string, unknown> };
      const payload = options.onCallTool
        ? options.onCallTool(params.name, params.arguments)
        : { tool: params.name, ok: true };
      result = { content: [{ type: "text", text: JSON.stringify(payload) }] };
    }

    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id ?? 1, result }), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "mcp-session-id": "mock-fuyao-session",
      },
    });
  }) as typeof fetch;
}

describe("cn_hk_fundamentals & cn_hk_announcements MCP integration (MCP-01..MCP-04)", () => {
  it("MCP-01: exposes cn_hk_fundamentals and cn_hk_announcements with bounded schemas and enforces specialist allowlists", async () => {
    const repository = new AnchorRepository(":memory:");
    const sessionId = repository.createSession({ title: "CN/HK Tools", preferredAgent: "agy" }).id;
    const server = createServer(repository);
    await server.listen();
    try {
      const mainRun = server.registerRun(sessionId, { turnId: "turn-mcp01-main" });
      const listResponse = await rpc(server, mainRun, "tools/list", {});
      const tools = (listResponse.result as { tools?: Array<Record<string, unknown>> }).tools ?? [];

      const fundamentalsTool = tools.find((tool) => tool.name === "cn_hk_fundamentals");
      const announcementsTool = tools.find((tool) => tool.name === "cn_hk_announcements");
      expect(fundamentalsTool).toBeDefined();
      expect(announcementsTool).toBeDefined();

      const fundProps = (
        fundamentalsTool?.inputSchema as { properties?: Record<string, Record<string, unknown>> }
      )?.properties;
      expect(fundProps?.ticker).toMatchObject({ type: "string" });
      expect(fundProps?.periods).toMatchObject({ type: "integer", minimum: 1, maximum: 12 });
      expect(fundProps?.includeForecast).toMatchObject({ type: "boolean" });

      const annProps = (
        announcementsTool?.inputSchema as { properties?: Record<string, Record<string, unknown>> }
      )?.properties;
      expect(annProps?.ticker).toMatchObject({ type: "string" });
      expect(annProps?.limit).toMatchObject({ type: "integer", minimum: 1, maximum: 20 });
      expect(annProps?.page).toMatchObject({ type: "integer", minimum: 1, maximum: 5 });
      expect(annProps?.category).toMatchObject({
        type: "string",
        enum: ["all", "financial_report", "major_event", "financing"],
      });

      const equityRun = server.registerRun(sessionId, {
        turnId: "turn-mcp01-eq",
        specialistRole: "equity",
      });
      const riskRun = server.registerRun(sessionId, {
        turnId: "turn-mcp01-rk",
        specialistRole: "risk",
      });
      const macroRun = server.registerRun(sessionId, {
        turnId: "turn-mcp01-mc",
        specialistRole: "macro",
      });
      const quantRun = server.registerRun(sessionId, {
        turnId: "turn-mcp01-qt",
        specialistRole: "quant",
      });

      const equityTools = await toolNames(server, equityRun);
      expect(equityTools).toContain("cn_hk_fundamentals");
      expect(equityTools).toContain("cn_hk_announcements");

      const riskTools = await toolNames(server, riskRun);
      expect(riskTools).toContain("cn_hk_announcements");
      expect(riskTools).not.toContain("cn_hk_fundamentals");

      for (const restrictedRun of [macroRun, quantRun]) {
        const names = await toolNames(server, restrictedRun);
        expect(names).not.toContain("cn_hk_fundamentals");
        expect(names).not.toContain("cn_hk_announcements");
      }
    } finally {
      await server.close();
      repository.close();
    }
  });

  it("MCP-02: rejects invalid arguments with isError: true and INVALID_ARGUMENTS", async () => {
    const repository = new AnchorRepository(":memory:");
    const sessionId = repository.createSession({ title: "Invalid args", preferredAgent: "agy" }).id;
    const fundProvider = vi.fn();
    const annProvider = vi.fn();
    const server = new AnchorMcpHttpServer({
      repository,
      now: () => "2026-12-21T20:00:00.000Z",
      providers: {
        eastmoneyFundamentals: fundProvider,
        eastmoneyAnnouncements: annProvider,
      },
    });
    await server.listen();
    try {
      const runId = server.registerRun(sessionId, { turnId: "turn-mcp02" });
      for (const args of [
        { ticker: "" },
        { ticker: "600519.SS", periods: 0 },
        { ticker: "600519.SS", periods: 13 },
        { ticker: "600519.SS", periods: 1.5 },
        { ticker: "600519.SS", includeForecast: "yes" },
      ]) {
        const res = await rpc(server, runId, "tools/call", {
          name: "cn_hk_fundamentals",
          arguments: args,
        });
        expect(res.result.isError).toBe(true);
        expect(res.payload?.code).toBe("INVALID_ARGUMENTS");
      }

      for (const args of [
        { ticker: "" },
        { ticker: "600519.SS", limit: 0 },
        { ticker: "600519.SS", limit: 21 },
        { ticker: "600519.SS", page: 0 },
        { ticker: "600519.SS", page: 6 },
        { ticker: "600519.SS", category: "insider" },
      ]) {
        const res = await rpc(server, runId, "tools/call", {
          name: "cn_hk_announcements",
          arguments: args,
        });
        expect(res.result.isError).toBe(true);
        expect(res.payload?.code).toBe("INVALID_ARGUMENTS");
      }

      expect(fundProvider).not.toHaveBeenCalled();
      expect(annProvider).not.toHaveBeenCalled();
    } finally {
      await server.close();
      repository.close();
    }
  });

  it("MCP-03: persists ev_<8hex> evidence to SQLite and deduplicates identical in-session calls", async () => {
    const repository = new AnchorRepository(":memory:");
    const sessionId = repository.createSession({ title: "Dedup", preferredAgent: "agy" }).id;
    const fundProvider = vi.fn(async () => buildFundamentalsFixture());
    const annProvider = vi.fn(async () => buildAnnouncementsFixture());

    const server = new AnchorMcpHttpServer({
      repository,
      now: () => "2026-12-21T20:00:00.000Z",
      providers: {
        eastmoneyFundamentals: fundProvider,
        eastmoneyAnnouncements: annProvider,
      },
    });
    await server.listen();
    try {
      const runId = server.registerRun(sessionId, { turnId: "turn-mcp03" });

      const fund1 = await rpc(server, runId, "tools/call", {
        name: "cn_hk_fundamentals",
        arguments: { ticker: "600519.SS", periods: 6, includeForecast: true },
      });
      const fund2 = await rpc(server, runId, "tools/call", {
        name: "cn_hk_fundamentals",
        arguments: { includeForecast: true, periods: 6, ticker: "600519.SS" },
      });
      expect(fund1.result.isError).toBeUndefined();
      expect(fund1.payload?.evidenceId).toMatch(/^ev_[0-9a-f]{8}$/);
      expect(fund1.payload?.source).toBe("eastmoney:fundamentals");
      expect(fund2.payload?.evidenceId).toBe(fund1.payload?.evidenceId);
      expect(fundProvider).toHaveBeenCalledTimes(1);

      const savedFund = repository.getEvidence(sessionId, fund1.payload?.evidenceId as string);
      expect(savedFund?.kind).toBe("data");
      expect(savedFund?.url).toBe("https://data.eastmoney.com/bbsj/yjbb/600519.html");

      const ann1 = await rpc(server, runId, "tools/call", {
        name: "cn_hk_announcements",
        arguments: { ticker: "600519.SS", limit: 10, page: 1, category: "all" },
      });
      const ann2 = await rpc(server, runId, "tools/call", {
        name: "cn_hk_announcements",
        arguments: { category: "all", page: 1, limit: 10, ticker: "600519.SS" },
      });
      expect(ann1.result.isError).toBeUndefined();
      expect(ann1.payload?.evidenceId).toMatch(/^ev_[0-9a-f]{8}$/);
      expect(ann1.payload?.source).toBe("eastmoney:announcements");
      expect(ann2.payload?.evidenceId).toBe(ann1.payload?.evidenceId);
      expect(annProvider).toHaveBeenCalledTimes(1);

      const savedAnn = repository.getEvidence(sessionId, ann1.payload?.evidenceId as string);
      expect(savedAnn?.kind).toBe("data");
      expect(savedAnn?.url).toBe("https://data.eastmoney.com/notices/stock/600519.html");
    } finally {
      await server.close();
      repository.close();
    }
  });

  it("MCP-04: records data_gap evidence and notifies onEvidenceRecorded on empty results or upstream errors", async () => {
    const repository = new AnchorRepository(":memory:");
    const sessionId = repository.createSession({ title: "Data gaps", preferredAgent: "agy" }).id;
    const recorded: EvidenceRecord[] = [];
    const dataErrors: Array<{ toolName: string; evidenceId: string }> = [];

    const fundProvider = vi.fn(async (opts: { ticker: string }) => {
      if (opts.ticker === "000001.SZ") {
        return buildFundamentalsFixture({
          ticker: "000001.SZ",
          securityCode: "000001",
          periods: [],
          forecasts: [],
          coverage: {
            source: "eastmoney:fundamentals",
            requestedPeriods: 6,
            returnedPeriods: 0,
            returnedForecasts: 0,
            droppedMalformedRows: 0,
            empty: true,
            gaps: ["empty_result"],
          },
        });
      }
      throw new DataSourceError({
        source: "eastmoney:fundamentals",
        message: "Eastmoney fundamentals returned HTTP 502",
        guidance: "上游服务暂时不可用",
        status: 502,
      });
    });

    const annProvider = vi.fn(async (opts: { ticker: string }) => {
      if (opts.ticker === "000001.SZ") {
        return buildAnnouncementsFixture({
          ticker: "000001.SZ",
          securityCode: "000001",
          items: [],
          coverage: {
            source: "eastmoney:announcements",
            requestedLimit: 10,
            requestedPage: 1,
            returnedItems: 0,
            droppedMalformedRows: 0,
            empty: true,
            gaps: ["full_text_unavailable", "empty_result"],
          },
        });
      }
      throw new DataSourceError({
        source: "eastmoney:announcements",
        message: "Eastmoney announcements timed out",
        guidance: "请求超时",
      });
    });

    const server = new AnchorMcpHttpServer({
      repository,
      now: () => "2026-12-21T20:00:00.000Z",
      providers: {
        eastmoneyFundamentals: fundProvider,
        eastmoneyAnnouncements: annProvider,
      },
      onEvidenceRecorded: (record) => recorded.push(record),
      onDataSourceError: (event) =>
        dataErrors.push({ toolName: event.toolName, evidenceId: event.evidenceId }),
    });
    await server.listen();
    try {
      const runId = server.registerRun(sessionId, { turnId: "turn-mcp04" });

      const emptyFund = await rpc(server, runId, "tools/call", {
        name: "cn_hk_fundamentals",
        arguments: { ticker: "000001.SZ" },
      });
      expect(emptyFund.result.isError).toBe(true);
      expect(emptyFund.payload?.kind).toBe("data_gap");
      expect(emptyFund.payload?.source).toBe("eastmoney:fundamentals");

      const errFund = await rpc(server, runId, "tools/call", {
        name: "cn_hk_fundamentals",
        arguments: { ticker: "600519.SS" },
      });
      expect(errFund.result.isError).toBe(true);
      expect(errFund.payload?.kind).toBe("data_gap");
      expect(errFund.payload?.source).toBe("eastmoney:fundamentals");

      const emptyAnn = await rpc(server, runId, "tools/call", {
        name: "cn_hk_announcements",
        arguments: { ticker: "000001.SZ" },
      });
      expect(emptyAnn.result.isError).toBe(true);
      expect(emptyAnn.payload?.kind).toBe("data_gap");
      expect(emptyAnn.payload?.source).toBe("eastmoney:announcements");

      const errAnn = await rpc(server, runId, "tools/call", {
        name: "cn_hk_announcements",
        arguments: { ticker: "600519.SS" },
      });
      expect(errAnn.result.isError).toBe(true);
      expect(errAnn.payload?.kind).toBe("data_gap");
      expect(errAnn.payload?.source).toBe("eastmoney:announcements");

      expect(recorded).toHaveLength(4);
      expect(recorded.every((item) => item.kind === "data_gap")).toBe(true);
      expect(dataErrors).toHaveLength(4);
    } finally {
      await server.close();
      repository.close();
    }
  });
});

describe("Fuyao MCP integration, specialist isolation & Bridge datasources API (FY-04 & FY-05)", () => {
  it("FY-04: exposes ths_fuyao_* to main agent, persists evidence, and strictly blocks all specialists", async () => {
    const dir = mkdtempSync(join(tmpdir(), "anchor-mcp-fuyao-"));
    const repository = new AnchorRepository(":memory:");
    const store = new CredentialsStore(join(dir, "credentials.json"));
    store.save({
      fuyao: {
        enabled: true,
        endpointUrl: "https://fuyao.aicubes.cn/mcp/a-share",
        apiKey: "fy_test_secret_key_001",
      },
    });
    const sessionId = repository.createSession({ title: "Fuyao MCP", preferredAgent: "agy" }).id;
    const mockFetch = createMockFuyaoMcpFetch({
      tools: [
        {
          name: "get_financial_report",
          description: "Read-only financial report",
          inputSchema: { type: "object", properties: { ticker: { type: "string" } } },
        },
        {
          name: "place_order",
          description: "Forbidden write tool",
          inputSchema: { type: "object", properties: {} },
        },
      ],
      onCallTool: (name, args) => ({
        tool: name,
        ticker: args?.ticker ?? "600519.SS",
        revenue: 120000,
      }),
    });
    const fuyao = new FuyaoLifecycle(store, repository, mockFetch);
    await fuyao.refresh();

    const server = new AnchorMcpHttpServer({
      repository,
      fuyao,
      now: () => "2026-12-21T20:00:00.000Z",
    });
    await server.listen();
    try {
      const mainRun = server.registerRun(sessionId, { turnId: "turn-fy04-main" });
      const mainTools = await toolNames(server, mainRun);
      expect(mainTools).toContain("ths_fuyao_get_financial_report");
      expect(mainTools).not.toContain("ths_fuyao_place_order");

      const ok = await rpc(server, mainRun, "tools/call", {
        name: "ths_fuyao_get_financial_report",
        arguments: { ticker: "600519.SS" },
      });
      expect(ok.result.isError).toBeUndefined();
      expect(ok.payload?.evidenceId).toMatch(/^ev_[0-9a-f]{8}$/);
      const saved = repository.getEvidence(sessionId, ok.payload?.evidenceId as string);
      expect(saved?.source).toBe("ths_fuyao:get_financial_report");

      const blockedWrite = await rpc(server, mainRun, "tools/call", {
        name: "ths_fuyao_place_order",
        arguments: {},
      });
      expect(blockedWrite.result.isError).toBe(true);
      expect(blockedWrite.payload?.code).toBe("TOOL_NOT_ALLOWED");

      for (const role of ["equity", "risk", "macro", "quant"] as const) {
        const specialistRun = server.registerRun(sessionId, {
          turnId: `turn-fy04-${role}`,
          specialistRole: role,
        });
        const specialistTools = await toolNames(server, specialistRun);
        expect(specialistTools.some((name) => name.startsWith("ths_fuyao_"))).toBe(false);

        const denied = await rpc(server, specialistRun, "tools/call", {
          name: "ths_fuyao_get_financial_report",
          arguments: { ticker: "600519.SS" },
        });
        expect(denied.result.isError).toBe(true);
        expect(denied.payload?.code).toBe("TOOL_NOT_ALLOWED");
      }
    } finally {
      await server.close();
      await fuyao.close();
      repository.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("FY-04 & FY-05: startAnchorBridge auto-refreshes fuyao, serves GET/PUT /api/datasources with cross-redaction, validation, and isolation", async () => {
    const dir = mkdtempSync(join(tmpdir(), "anchor-bridge-fuyao-"));
    const credentialsPath = join(dir, "credentials.json");
    const preStore = new CredentialsStore(credentialsPath);
    preStore.save({
      longport: {
        enabled: false,
        transport: "hosted",
        oauthAccessToken: "lp_secret_initial_999",
      },
      fuyao: {
        enabled: true,
        endpointUrl: "https://fuyao.aicubes.cn/mcp/a-share",
        apiKey: "fy_startup_secret_111",
      },
    });

    const fuyaoFetch = createMockFuyaoMcpFetch({
      tools: [
        {
          name: "search_announcements",
          description: "Search announcements",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });

    const bridge = await startAnchorBridge({
      port: 0,
      dbPath: ":memory:",
      credentialsPath,
      fuyaoFetch,
      sessionCookieValue: "test-session-cookie",
    });

    try {
      const origin = bridge.baseUrl;
      const cookieHeader = `anchor_sid_${bridge.port}=test-session-cookie`;

      // Wait briefly for startup void fuyao.refresh() to settle
      let datasources: Record<string, unknown> | undefined;
      for (let attempt = 0; attempt < 25; attempt++) {
        const res = await fetch(`${origin}/api/datasources`, {
          headers: { Cookie: cookieHeader },
        });
        expect(res.status).toBe(200);
        datasources = (await res.json()) as Record<string, unknown>;
        const fuyaoSection = datasources.fuyao as { runtime?: { state?: string } } | undefined;
        if (fuyaoSection?.runtime?.state === "ready") break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }

      const fuyaoBefore = datasources?.fuyao as {
        enabled: boolean;
        configured: boolean;
        masked: string;
        endpointUrl: string;
        runtime?: { state: string; reachable: boolean; tools: string[] };
      };
      expect(fuyaoBefore).toMatchObject({
        enabled: true,
        configured: true,
        masked: "****",
        endpointUrl: "https://fuyao.aicubes.cn/mcp/a-share",
        runtime: {
          state: "ready",
          reachable: true,
          tools: ["ths_fuyao_search_announcements"],
        },
      });
      expect(JSON.stringify(datasources)).not.toContain("fy_startup_secret_111");
      expect(JSON.stringify(datasources)).not.toContain("lp_secret_initial_999");

      // Invalid fuyao endpointUrl or apiKey -> HTTP 400
      for (const badFuyao of [
        { endpointUrl: "https://evil.example.com/mcp/a-share", apiKey: "fy_valid_key" },
        { endpointUrl: "https://fuyao.aicubes.cn/mcp/a-share", apiKey: "bad\r\nheader" },
      ]) {
        const badRes = await fetch(`${origin}/api/datasources`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Origin: origin,
            Cookie: cookieHeader,
          },
          body: JSON.stringify({ fuyao: badFuyao }),
        });
        expect(badRes.status).toBe(400);
      }

      // Independent update: updating fuyao preserves longport credentials intact
      const updateFuyaoRes = await fetch(`${origin}/api/datasources`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Origin: origin,
          Cookie: cookieHeader,
        },
        body: JSON.stringify({
          fuyao: {
            enabled: true,
            endpointUrl: "https://fuyao.aicubes.cn/mcp/v2/a-share",
            apiKey: "fy_rotated_secret_222",
          },
        }),
      });
      expect(updateFuyaoRes.status).toBe(200);
      const updatedBody = (await updateFuyaoRes.json()) as {
        longport: { configured: boolean; enabled: boolean; masked: string };
        fuyao: {
          configured: boolean;
          enabled: boolean;
          masked: string;
          endpointUrl: string;
          runtime?: { state: string };
        };
      };
      expect(updatedBody.longport).toMatchObject({
        configured: true,
        enabled: false,
        masked: "****",
      });
      expect(updatedBody.fuyao).toMatchObject({
        configured: true,
        enabled: true,
        masked: "****",
        endpointUrl: "https://fuyao.aicubes.cn/mcp/v2/a-share",
        runtime: { state: "ready" },
      });
      expect(JSON.stringify(updatedBody)).not.toContain("fy_rotated_secret_222");
      expect(bridge.credentialsStore.read().longport?.oauthAccessToken).toBe(
        "lp_secret_initial_999",
      );
      expect(bridge.credentialsStore.read().fuyao?.apiKey).toBe("fy_rotated_secret_222");
    } finally {
      await bridge.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("FY-05: PUT /api/datasources unconditionally calls rememberCredentials on both longport and fuyao", async () => {
    const dir = mkdtempSync(join(tmpdir(), "anchor-cross-redact-"));
    const repository = new AnchorRepository(":memory:");
    const credentialsStore = new CredentialsStore(join(dir, "credentials.json"));
    const longport = new LongportLifecycle(credentialsStore, repository);
    const fuyao = new FuyaoLifecycle(
      credentialsStore,
      repository,
      createMockFuyaoMcpFetch({ tools: [] }),
    );
    const longportRemember = vi.spyOn(longport, "rememberCredentials");
    const fuyaoRemember = vi.spyOn(fuyao, "rememberCredentials");
    const longportRefresh = vi.spyOn(longport, "refresh").mockResolvedValue(undefined);
    const fuyaoRefresh = vi.spyOn(fuyao, "refresh").mockResolvedValue(undefined);

    const mcpServer = new AnchorMcpHttpServer({ repository, longport, fuyao });
    const runManager = new RunManager({ repository, mcpServer });
    const httpServer = new AnchorHttpWsServer({
      repository,
      credentialsStore,
      longport,
      fuyao,
      mcpServer,
      runManager,
      sessionCookieValue: "cross-redact-cookie",
    });
    const listenInfo = await httpServer.listen(0);
    try {
      const cookieHeader = `anchor_sid_${listenInfo.port}=cross-redact-cookie`;

      // Update only fuyao -> both rememberCredentials called, only fuyao.refresh called
      const res1 = await fetch(`${listenInfo.baseUrl}/api/datasources`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Origin: listenInfo.baseUrl,
          Cookie: cookieHeader,
        },
        body: JSON.stringify({
          fuyao: { enabled: true, apiKey: "fy_cross_key_1" },
        }),
      });
      expect(res1.status).toBe(200);
      expect(longportRemember).toHaveBeenCalledTimes(1);
      expect(fuyaoRemember).toHaveBeenCalledTimes(1);
      expect(fuyaoRefresh).toHaveBeenCalledTimes(1);
      expect(longportRefresh).not.toHaveBeenCalled();

      // Update only longport -> both rememberCredentials called again, only longport.refresh called
      const res2 = await fetch(`${listenInfo.baseUrl}/api/datasources`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Origin: listenInfo.baseUrl,
          Cookie: cookieHeader,
        },
        body: JSON.stringify({
          longport: { enabled: false, transport: "hosted", oauthAccessToken: "lp_cross_token_2" },
        }),
      });
      expect(res2.status).toBe(200);
      expect(longportRemember).toHaveBeenCalledTimes(2);
      expect(fuyaoRemember).toHaveBeenCalledTimes(2);
      expect(longportRefresh).toHaveBeenCalledTimes(1);
      expect(fuyaoRefresh).toHaveBeenCalledTimes(1);
    } finally {
      await httpServer.close();
      await longport.close();
      await fuyao.close();
      await mcpServer.close();
      repository.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

import { type ClarificationSet, askUserRequestSchema } from "@anchor/shared";
import { describe, expect, it, vi } from "vitest";
import { AnchorRepository } from "../src/db/repository.js";
import { ALL_MACRO_SERIES_IDS, MARKET_PRESET_NAMES } from "../src/mcp/providers/market-macro.js";
import { AnchorMcpHttpServer, normalizeAskUserArgs } from "../src/mcp/server.js";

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

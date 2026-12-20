import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { EvidenceRecord } from "@anchor/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AnchorRepository } from "../src/db/repository.js";
import { QUANT_TOOL_NAMES } from "../src/mcp/compute-tools.js";
import { PassthroughMcpProxy, type UpstreamMcpClient } from "../src/mcp/passthrough-proxy.js";
import { DataSourceError } from "../src/mcp/providers/sec-edgar.js";
import {
  AnchorMcpHttpServer,
  MAX_MCP_PREVIEW_BYTES,
  type McpDataSourceErrorEvent,
  type McpToolCalledEvent,
  type RunAgentRequest,
} from "../src/mcp/server.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SHIM_SCRIPT_PATH = path.resolve(__dirname, "../src/mcp/stdio-shim.ts");
const TSX_BIN_PATH = path.resolve(__dirname, "../../../node_modules/.bin/tsx");

interface RawHttpResponse {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function sendRawHttp(options: {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<RawHttpResponse> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: options.port,
        method: options.method,
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

async function callMcpJsonRpc(
  port: number,
  runId: string,
  payload: Record<string, unknown>,
): Promise<{ statusCode: number; json: Record<string, unknown> | null; raw: string }> {
  const body = JSON.stringify(payload);
  const res = await sendRawHttp({
    port,
    method: "POST",
    path: `/mcp/${runId}`,
    headers: {
      Host: `127.0.0.1:${port}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "Content-Length": String(Buffer.byteLength(body, "utf8")),
    },
    body,
  });
  let json: Record<string, unknown> | null = null;
  if (res.body.trim().length > 0) {
    json = JSON.parse(res.body) as Record<string, unknown>;
  }
  return { statusCode: res.statusCode, json, raw: res.body };
}

function parseToolResultText(rpcResponse: Record<string, unknown> | null): {
  isError: boolean;
  text: string;
  parsed: Record<string, unknown>;
} {
  const result = (rpcResponse?.result ?? {}) as {
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
  };
  const text = result.content?.[0]?.text ?? "";
  return {
    isError: Boolean(result.isError),
    text,
    parsed: JSON.parse(text) as Record<string, unknown>,
  };
}

function generateTradingSeries(days: number): { dates: string[]; closes: number[] } {
  const dates: string[] = [];
  const closes: number[] = [];
  const start = new Date(Date.UTC(2025, 0, 2));
  let price = 100;
  for (let i = 0; i < days; i++) {
    const d = new Date(start.getTime() + i * 86_400_000);
    dates.push(d.toISOString().slice(0, 10));
    const delta = i % 5 === 0 ? -0.012 : i % 3 === 0 ? 0.018 : 0.004;
    price = Number((price * (1 + delta)).toFixed(4));
    closes.push(price);
  }
  return { dates, closes };
}

describe("AnchorMcpHttpServer & stdio-shim", () => {
  let tempDir: string;
  let repository: AnchorRepository;
  let sessionId: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), "anchor-mcp-test-"));
    repository = new AnchorRepository(path.join(tempDir, "anchor.sqlite"));
    const session = repository.createSession({
      title: "AAPL Full Analysis",
      ticker: "AAPL",
      preferredAgent: "agy",
    });
    sessionId = session.id;
  });

  afterEach(() => {
    repository.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("lists built-in tools without record_evidence or record_data_gap and merges passthrough allowlist", async () => {
    const upstreamCalls: Array<{ name: string; args?: Record<string, unknown> }> = [];
    const fakeClient: UpstreamMcpClient = {
      async listTools() {
        return {
          tools: [
            { name: "quote", description: "Read-only quote", inputSchema: { type: "object" } },
            { name: "submit_order", description: "Write order", inputSchema: { type: "object" } },
          ],
        };
      },
      async callTool(params) {
        upstreamCalls.push({
          name: params.name,
          ...(params.arguments ? { args: params.arguments } : {}),
        });
        return {
          content: [{ type: "text", text: JSON.stringify({ symbol: "AAPL.US", price: 215.5 }) }],
        };
      },
      async close() {},
    };
    const proxy = new PassthroughMcpProxy({ repository, client: fakeClient });

    const server = new AnchorMcpHttpServer({
      repository,
      passthroughProxy: proxy,
    });
    const { port } = await server.listen(0);
    const runId = server.registerRun(sessionId);

    try {
      expect(runId).toMatch(/^[0-9a-f]{32}$/);
      const otherRun = server.registerRun(sessionId, { allowDelegation: false });
      expect(server.hasListedTools(runId)).toBe(false);
      expect(server.hasListedTools(otherRun)).toBe(false);

      const listRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      });
      expect(listRes.statusCode).toBe(200);
      expect(server.hasListedTools(runId)).toBe(true);
      expect(server.hasListedTools(otherRun)).toBe(false);
      const tools = (
        (listRes.json?.result as { tools?: Array<{ name: string }> })?.tools ?? []
      ).map((t) => t.name);

      expect(tools).toContain("yahoo_quote");
      expect(tools).toContain("yahoo_price_history");
      expect(tools).toContain("sec_company_facts");
      expect(tools).toContain("sec_filings");
      expect(tools).toContain("quant_dcf");
      expect(tools).toContain("quant_risk");
      expect(tools).toContain("quant_series");
      expect(tools).toContain("get_evidence");
      expect(tools).toContain("list_evidence");
      expect(tools).toContain("longport_quote");

      expect(tools).not.toContain("record_evidence");
      expect(tools).not.toContain("record_data_gap");
      expect(tools).not.toContain("longport_submit_order");
      expect(tools).not.toContain("submit_order");

      // Forwarding allowlisted passthrough tool works and mints evidence
      const quoteRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "longport_quote", arguments: { symbol: "AAPL.US" } },
      });
      const quoteParsed = parseToolResultText(quoteRes.json);
      expect(quoteParsed.isError).toBe(false);
      expect(quoteParsed.parsed.evidenceId).toMatch(/^ev_[0-9a-f]{8}$/);
      expect(upstreamCalls).toHaveLength(1);

      // Calling write tool through MCP is hard-rejected without reaching upstream
      const orderRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "longport_submit_order", arguments: { symbol: "AAPL.US", qty: 10 } },
      });
      const orderParsed = parseToolResultText(orderRes.json);
      expect(orderParsed.isError).toBe(true);
      expect(orderParsed.parsed.code).toBe("TOOL_NOT_ALLOWED");
      expect(upstreamCalls).toHaveLength(1);
      expect(server.unregisterRun(runId)).toBe(true);
      expect(server.hasListedTools(runId)).toBe(false);
      expect(server.hasListedTools(otherRun)).toBe(false);
    } finally {
      await server.close();
    }
  });

  it("TC-MCP-01: resolves references pre-Zod for quant_risk, quant_dcf, and quant_series and persists compute evidence", async () => {
    const recorded: EvidenceRecord[] = [];
    const server = new AnchorMcpHttpServer({
      repository,
      onEvidenceRecorded: (rec) => recorded.push(rec),
    });
    const { port } = await server.listen(0);
    const runId = server.registerRun(sessionId);

    try {
      const { dates, closes } = generateTradingSeries(130);
      const priceRecord = repository.recordEvidence({
        sessionId,
        kind: "data",
        source: "yahoo:price_history",
        title: "Yahoo Price History: AAPL",
        asOf: "2026-01-15T00:00:00.000Z",
        summary: "130 daily closes",
        rawPayload: {
          ticker: "AAPL",
          dates,
          closes,
          perYear: 252,
        },
      });

      const financialsRecord = repository.recordEvidence({
        sessionId,
        kind: "data",
        source: "sec:company_facts",
        title: "SEC Company Facts: AAPL",
        asOf: "2026-01-15",
        summary: "Cash flow base and net debt",
        rawPayload: {
          baseFcf: 100_000_000_000,
          netDebt: -50_000_000_000,
          shares: 15_000_000_000,
        },
      });

      // quant_risk with Pre-Zod references
      const riskRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: {
          name: "quant_risk",
          arguments: {
            prices: { ref: priceRecord.evidenceId, path: "closes" },
            dates: { ref: priceRecord.evidenceId, path: "dates" },
            perYear: 252,
          },
        },
      });
      expect(riskRes.statusCode).toBe(200);
      const riskParsed = parseToolResultText(riskRes.json);
      expect(riskParsed.isError).toBe(false);
      expect(riskParsed.parsed.kind).toBe("compute");
      expect(riskParsed.parsed.evidenceId).toMatch(/^ev_[0-9a-f]{8}$/);
      const riskData = riskParsed.parsed.data as Record<string, unknown>;
      expect(typeof riskData.volatility_pct).toBe("number");
      expect(typeof riskData.sharpe).toBe("number");
      expect(typeof riskData.var_95_1d_pct).toBe("number");
      expect(riskData.max_drawdown).toBeTruthy();

      const persistedRisk = repository.getEvidence(
        sessionId,
        riskParsed.parsed.evidenceId as string,
      );
      expect(persistedRisk?.kind).toBe("compute");
      expect(persistedRisk?.source).toBe("quant:risk");
      expect(persistedRisk?.rawPayload).toMatchObject({
        riskPriceHistoryEvidenceId: priceRecord.evidenceId,
      });

      // quant_dcf with Pre-Zod references
      const dcfRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: {
          name: "quant_dcf",
          arguments: {
            base: { ref: financialsRecord.evidenceId, path: "baseFcf" },
            stages: [{ years: 5, growth_pct: 8 }],
            terminal_growth_pct: 2.5,
            discount_pct: 9,
            net_debt: { ref: financialsRecord.evidenceId, path: "netDebt" },
            shares: { ref: financialsRecord.evidenceId, path: "shares" },
          },
        },
      });
      const dcfParsed = parseToolResultText(dcfRes.json);
      expect(dcfParsed.isError).toBe(false);
      expect(dcfParsed.parsed.kind).toBe("compute");
      expect(dcfParsed.parsed.evidenceId).toMatch(/^ev_[0-9a-f]{8}$/);
      const dcfData = dcfParsed.parsed.data as Record<string, unknown>;
      expect(typeof dcfData.equity_value).toBe("number");
      expect(typeof dcfData.per_share).toBe("number");

      // quant_dcf in wacc mode
      const waccRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 12,
        method: "tools/call",
        params: {
          name: "quant_dcf",
          arguments: {
            mode: "wacc",
            risk_free_pct: 4.2,
            beta: 1.15,
            equity_risk_premium_pct: 5.0,
            cost_of_debt_pct: 4.8,
            tax_rate_pct: 16,
            equity_value: 3_000_000_000_000,
            debt_value: 100_000_000_000,
          },
        },
      });
      const waccParsed = parseToolResultText(waccRes.json);
      expect(waccParsed.isError).toBe(false);
      expect((waccParsed.parsed.data as Record<string, unknown>).wacc_pct).toBeTypeOf("number");

      // quant_series simple_returns with reference slice
      const seriesRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 13,
        method: "tools/call",
        params: {
          name: "quant_series",
          arguments: {
            operation: "simple_returns",
            values: { ref: priceRecord.evidenceId, path: "closes[-10:]" },
          },
        },
      });
      const seriesParsed = parseToolResultText(seriesRes.json);
      expect(seriesParsed.isError).toBe(false);
      expect((seriesParsed.parsed.data as { count: number }).count).toBe(9);
      expect(recorded.length).toBeGreaterThanOrEqual(4);
    } finally {
      await server.close();
    }
  });

  it("TC-MCP-03: persists full 40 KB payload in SQLite, truncates preview <= 12 KB, and supports get_evidence slicing & error reporting", async () => {
    const padding = "x".repeat(42 * 1024);
    const largePayload = {
      cik: "0000320193",
      ticker: "AAPL",
      asOf: "2026-01-15",
      sourceUrl: "https://www.sec.gov/edgar/browse/?CIK=0000320193",
      facts: {
        us_gaap: {
          Revenues: {
            fy2025: 391_035_000_000,
            unit: "USD",
          },
        },
      },
      rawBlob: padding,
    };

    const server = new AnchorMcpHttpServer({
      repository,
      providers: {
        secCompanyFacts: async () => largePayload,
      },
    });
    const { port } = await server.listen(0);
    const runId = server.registerRun(sessionId);

    try {
      // 1. Call data tool returning > 40 KB payload
      const callRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 20,
        method: "tools/call",
        params: { name: "sec_company_facts", arguments: { tickerOrCik: "AAPL" } },
      });
      expect(callRes.statusCode).toBe(200);
      const { isError, text, parsed } = parseToolResultText(callRes.json);
      expect(isError).toBe(false);
      expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(MAX_MCP_PREVIEW_BYTES);
      expect(parsed.truncated).toBe(true);
      expect(parsed.evidenceId).toMatch(/^ev_[0-9a-f]{8}$/);
      expect(parsed.source).toBe("sec:company_facts");
      expect(parsed.asOf).toBe("2026-01-15");
      expect(String(parsed.hint)).toContain("get_evidence");

      // SQLite stores full 40+ KB payload untouched
      const evidenceId = parsed.evidenceId as string;
      const stored = repository.getEvidence(sessionId, evidenceId);
      expect(stored).not.toBeNull();
      expect(Buffer.byteLength(JSON.stringify(stored?.rawPayload), "utf8")).toBeGreaterThan(
        40 * 1024,
      );

      // 2. Slice specific nested field via get_evidence
      const sliceRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 21,
        method: "tools/call",
        params: {
          name: "get_evidence",
          arguments: { evidenceId, path: "facts.us_gaap.Revenues" },
        },
      });
      const sliceParsed = parseToolResultText(sliceRes.json);
      expect(sliceParsed.isError).toBe(false);
      expect(sliceParsed.parsed.data).toEqual({
        fy2025: 391_035_000_000,
        unit: "USD",
      });

      // 3. Invalid path returns explicit structured error
      const badPathRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 22,
        method: "tools/call",
        params: {
          name: "get_evidence",
          arguments: { evidenceId, path: "facts.nonexistent[0]" },
        },
      });
      const badPathParsed = parseToolResultText(badPathRes.json);
      expect(badPathParsed.isError).toBe(true);
      expect(badPathParsed.parsed.code).toBe("PATH_NOT_FOUND");
      expect(String(badPathParsed.parsed.error)).toContain("nonexistent");

      // 4. list_evidence lists persisted evidence metadata
      const listEvRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 23,
        method: "tools/call",
        params: { name: "list_evidence", arguments: {} },
      });
      const listEvParsed = parseToolResultText(listEvRes.json);
      expect(listEvParsed.isError).toBe(false);
      expect(listEvParsed.parsed.count).toBe(1);
    } finally {
      await server.close();
    }
  });

  it("TC-MCP-04: auto-records data_gap on upstream 429/timeout and emits normalized DATA_SOURCE_ERROR", async () => {
    const dataSourceErrors: McpDataSourceErrorEvent[] = [];
    const recorded: EvidenceRecord[] = [];
    const toolEvents: McpToolCalledEvent[] = [];

    const server = new AnchorMcpHttpServer({
      repository,
      maxToolCalls: 2,
      providers: {
        secFilings: async () => {
          throw new DataSourceError({
            source: "sec-edgar",
            status: 429,
            message: "SEC EDGAR 请求失败（HTTP 429）",
            guidance: "SEC EDGAR 触发限流（HTTP 429），请稍后重试。",
          });
        },
        yahooQuote: async () => {
          throw new Error("ETIMEDOUT connecting to Yahoo Finance");
        },
      },
      onEvidenceRecorded: (rec) => recorded.push(rec),
      onToolCalled: (ev) => toolEvents.push(ev),
      onDataSourceError: (ev) => dataSourceErrors.push(ev),
    });
    const { port } = await server.listen(0);
    const runId = server.registerRun(sessionId);

    try {
      // 1. SEC 429 -> data_gap
      const secRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 30,
        method: "tools/call",
        params: { name: "sec_filings", arguments: { tickerOrCik: "AAPL" } },
      });
      const secParsed = parseToolResultText(secRes.json);
      expect(secParsed.isError).toBe(true);
      expect(secParsed.parsed.kind).toBe("data_gap");
      expect(secParsed.parsed.errorCode).toBe("DATA_SOURCE_ERROR");
      expect(secParsed.parsed.evidenceId).toMatch(/^ev_[0-9a-f]{8}$/);

      const gapRecord = repository.getEvidence(sessionId, secParsed.parsed.evidenceId as string);
      expect(gapRecord?.kind).toBe("data_gap");
      expect(dataSourceErrors).toHaveLength(1);
      expect(dataSourceErrors[0]?.errorCode).toBe("DATA_SOURCE_ERROR");

      // 2. Yahoo timeout -> data_gap
      const yahooRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 31,
        method: "tools/call",
        params: { name: "yahoo_quote", arguments: { ticker: "AAPL" } },
      });
      const yahooParsed = parseToolResultText(yahooRes.json);
      expect(yahooParsed.isError).toBe(true);
      expect(yahooParsed.parsed.kind).toBe("data_gap");
      expect(recorded).toHaveLength(2);

      // 3. Exceeding maxToolCalls (2) is rejected with LOCAL_RUNTIME_ERROR
      const overLimitRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 32,
        method: "tools/call",
        params: { name: "list_evidence", arguments: {} },
      });
      const overLimitParsed = parseToolResultText(overLimitRes.json);
      expect(overLimitParsed.isError).toBe(true);
      expect(overLimitParsed.parsed.errorCode).toBe("LOCAL_RUNTIME_ERROR");
      expect(server.getToolCallCount(runId)).toBe(2);
      expect(toolEvents.map((e) => e.status)).toEqual([
        "started",
        "failed",
        "started",
        "failed",
        "failed",
      ]);
      expect(toolEvents[0]?.callId).toBe(toolEvents[1]?.callId);
      expect(toolEvents[2]?.callId).toBe(toolEvents[3]?.callId);
      expect(new Set(toolEvents.map((e) => e.callId)).size).toBe(3);
      expect(toolEvents[3]?.callCount).toBe(toolEvents[4]?.callCount);
    } finally {
      await server.close();
    }
  });

  it("TC-SEC-05: enforces Host/Origin/runId security and handles agy acp discovery probes", async () => {
    const server = new AnchorMcpHttpServer({ repository });
    const { port } = await server.listen(0);
    const runId = server.registerRun(sessionId);

    try {
      const sampleBody = JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      });

      // 1. Any Origin header (even loopback) -> 403
      const originRes = await sendRawHttp({
        port,
        method: "POST",
        path: `/mcp/${runId}`,
        headers: {
          Host: `127.0.0.1:${port}`,
          Origin: `http://127.0.0.1:${port}`,
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(sampleBody)),
        },
        body: sampleBody,
      });
      expect(originRes.statusCode).toBe(403);

      // 2. Non-127.0.0.1 Host header -> 403
      const hostRes = await sendRawHttp({
        port,
        method: "POST",
        path: `/mcp/${runId}`,
        headers: {
          Host: "attacker.com",
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(sampleBody)),
        },
        body: sampleBody,
      });
      expect(hostRes.statusCode).toBe(403);

      // 3. Unknown / forged runId -> 404
      const unknownRunRes = await sendRawHttp({
        port,
        method: "POST",
        path: "/mcp/00000000000000000000000000000000",
        headers: {
          Host: `127.0.0.1:${port}`,
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(sampleBody)),
        },
        body: sampleBody,
      });
      expect(unknownRunRes.statusCode).toBe(404);

      // 4a. agy acp GET /.well-known/oauth-protected-resource* -> 404
      const wellKnownRoot = await sendRawHttp({
        port,
        method: "GET",
        path: "/.well-known/oauth-protected-resource",
        headers: { Host: `127.0.0.1:${port}` },
      });
      expect(wellKnownRoot.statusCode).toBe(404);

      const wellKnownNested = await sendRawHttp({
        port,
        method: "GET",
        path: `/.well-known/oauth-protected-resource/mcp/${runId}`,
        headers: { Host: `127.0.0.1:${port}` },
      });
      expect(wellKnownNested.statusCode).toBe(404);

      // 4b. agy acp POST server/discover -> 200 { jsonrpc: "2.0", id, result: {} }
      const discoverRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: "disc-1",
        method: "server/discover",
        params: {},
      });
      expect(discoverRes.statusCode).toBe(200);
      expect(discoverRes.json).toEqual({
        jsonrpc: "2.0",
        id: "disc-1",
        result: {},
      });

      // 4c. notifications/initialized and notifications/roots/list_changed -> 202
      const initNotif = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        method: "notifications/initialized",
      });
      expect(initNotif.statusCode).toBe(202);

      const rootsNotif = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        method: "notifications/roots/list_changed",
      });
      expect(rootsNotif.statusCode).toBe(202);

      // Unregistering runId immediately invalidates endpoint
      expect(server.unregisterRun(runId)).toBe(true);
      const afterUnregister = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 99,
        method: "tools/list",
        params: {},
      });
      expect(afterUnregister.statusCode).toBe(404);
    } finally {
      await server.close();
    }
  });

  it("TC-MCP-06: stdio-shim forwards 200 JSON-RPC responses and converts 404/500 HTTP errors into JSON-RPC error frames", async () => {
    const server = new AnchorMcpHttpServer({ repository });
    const { port } = await server.listen(0);
    const runId = server.registerRun(sessionId);

    // Helper to run stdio-shim child process with given ANCHOR_MCP_URL and stdin lines
    const runShimProcess = (mcpUrl: string, lines: string[]) =>
      new Promise<{ code: number | null; stdoutLines: string[]; stderr: string }>(
        (resolve, reject) => {
          const child = spawn(TSX_BIN_PATH, [SHIM_SCRIPT_PATH], {
            env: {
              ...process.env,
              ANCHOR_MCP_URL: mcpUrl,
            },
            stdio: ["pipe", "pipe", "pipe"],
          });

          let stdout = "";
          let stderr = "";
          child.stdout.setEncoding("utf8");
          child.stderr.setEncoding("utf8");
          child.stdout.on("data", (chunk: string) => {
            stdout += chunk;
          });
          child.stderr.on("data", (chunk: string) => {
            stderr += chunk;
          });
          child.once("error", reject);
          child.once("close", (code) => {
            const stdoutLines = stdout
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter((line) => line.length > 0);
            resolve({ code, stdoutLines, stderr });
          });

          for (const line of lines) {
            child.stdin.write(`${line}\n`);
          }
          child.stdin.end();
        },
      );

    // Mock 500 server
    const errorHttpServer = createServer((_req, res) => {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Simulated internal failure" }));
    });
    await new Promise<void>((resolve) => errorHttpServer.listen(0, "127.0.0.1", () => resolve()));
    const errorPort = (errorHttpServer.address() as AddressInfo).port;

    try {
      // 1. Normal 200 forwarding via real AnchorMcpHttpServer
      const okRun = await runShimProcess(server.getEndpointUrl(runId), [
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
        JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      ]);
      expect(okRun.code).toBe(0);
      expect(okRun.stdoutLines).toHaveLength(1);
      const okFrame = JSON.parse(okRun.stdoutLines[0] as string) as {
        jsonrpc: string;
        id: number;
        result?: { tools?: Array<{ name: string }> };
      };
      expect(okFrame.jsonrpc).toBe("2.0");
      expect(okFrame.id).toBe(1);
      expect(okFrame.result?.tools?.some((t) => t.name === "yahoo_quote")).toBe(true);

      // 2. 404 unknown runId -> standard JSON-RPC error frame with status 404
      const notFoundRun = await runShimProcess(`http://127.0.0.1:${port}/mcp/unknownrunid`, [
        JSON.stringify({ jsonrpc: "2.0", id: "req-404", method: "tools/list", params: {} }),
      ]);
      expect(notFoundRun.code).toBe(0);
      expect(notFoundRun.stdoutLines).toHaveLength(1);
      const err404 = JSON.parse(notFoundRun.stdoutLines[0] as string) as {
        jsonrpc: string;
        id: string;
        error?: { code: number; message: string; data?: { status?: number } };
      };
      expect(err404.jsonrpc).toBe("2.0");
      expect(err404.id).toBe("req-404");
      expect(err404.error?.message).toContain("404");
      expect(err404.error?.data?.status).toBe(404);

      // 3. 500 upstream error -> standard JSON-RPC error frame with status 500
      const serverErrRun = await runShimProcess(`http://127.0.0.1:${errorPort}/mcp/any`, [
        JSON.stringify({ jsonrpc: "2.0", id: 500, method: "tools/list", params: {} }),
      ]);
      expect(serverErrRun.code).toBe(0);
      expect(serverErrRun.stdoutLines).toHaveLength(1);
      const err500 = JSON.parse(serverErrRun.stdoutLines[0] as string) as {
        jsonrpc: string;
        id: number;
        error?: { code: number; message: string; data?: { status?: number } };
      };
      expect(err500.jsonrpc).toBe("2.0");
      expect(err500.id).toBe(500);
      expect(err500.error?.message).toContain("500");
      expect(err500.error?.data?.status).toBe(500);
    } finally {
      await new Promise<void>((resolve) => errorHttpServer.close(() => resolve()));
      await server.close();
    }
  });

  it("TC-P2-COMP-07: exposes all 9 quant_* tools and executes quant_calc & quant_indicators with Pre-Zod ref resolution", async () => {
    const server = new AnchorMcpHttpServer({ repository });
    const { port } = await server.listen(0);
    const runId = server.registerRun(sessionId);

    try {
      const listRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 100,
        method: "tools/list",
        params: {},
      });
      expect(listRes.statusCode).toBe(200);
      const toolNames = (
        (listRes.json?.result as { tools?: Array<{ name: string }> })?.tools ?? []
      ).map((t) => t.name);

      for (const quantTool of QUANT_TOOL_NAMES) {
        expect(toolNames).toContain(quantTool);
      }

      const { dates, closes } = generateTradingSeries(60);
      const highs = closes.map((c) => Number((c * 1.01).toFixed(4)));
      const lows = closes.map((c) => Number((c * 0.99).toFixed(4)));
      const priceRecord = repository.recordEvidence({
        sessionId,
        kind: "data",
        source: "yahoo:price_history",
        title: "Yahoo Price History: AAPL",
        asOf: "2026-01-15T00:00:00.000Z",
        summary: "60 daily OHLC bars",
        rawPayload: {
          ticker: "AAPL",
          dates,
          highs,
          lows,
          closes,
          perYear: 252,
        },
      });

      // 1. quant_calc with Pre-Zod reference slice
      const calcRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 101,
        method: "tools/call",
        params: {
          name: "quant_calc",
          arguments: {
            expression: "round(mean(recent), 2)",
            vars: {
              recent: { ref: priceRecord.evidenceId, path: "closes[-5:]" },
            },
          },
        },
      });
      expect(calcRes.statusCode).toBe(200);
      const calcParsed = parseToolResultText(calcRes.json);
      expect(calcParsed.isError).toBe(false);
      expect(Buffer.byteLength(calcParsed.text, "utf8")).toBeLessThanOrEqual(MAX_MCP_PREVIEW_BYTES);
      expect(calcParsed.parsed.kind).toBe("compute");
      expect(calcParsed.parsed.source).toBe("quant:calc");
      expect(calcParsed.parsed.evidenceId).toMatch(/^ev_[0-9a-f]{8}$/);
      expect(calcParsed.parsed.inputEvidenceIds).toEqual([priceRecord.evidenceId]);
      expect(typeof (calcParsed.parsed.data as Record<string, unknown>).value).toBe("number");

      const storedCalc = repository.getEvidence(sessionId, calcParsed.parsed.evidenceId as string);
      expect(storedCalc?.kind).toBe("compute");
      expect(storedCalc?.source).toBe("quant:calc");

      // 2. quant_indicators with full bars evidence reference
      const indRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 102,
        method: "tools/call",
        params: {
          name: "quant_indicators",
          arguments: {
            bars: { ref: priceRecord.evidenceId },
            indicators: [
              { name: "sma", periods: [5, 20] },
              { name: "rsi", periods: [14] },
            ],
            window: 20,
          },
        },
      });
      expect(indRes.statusCode).toBe(200);
      const indParsed = parseToolResultText(indRes.json);
      expect(indParsed.isError).toBe(false);
      expect(Buffer.byteLength(indParsed.text, "utf8")).toBeLessThanOrEqual(MAX_MCP_PREVIEW_BYTES);
      expect(indParsed.parsed.kind).toBe("compute");
      expect(indParsed.parsed.source).toBe("quant:indicators");
      expect(indParsed.parsed.evidenceId).toMatch(/^ev_[0-9a-f]{8}$/);
      expect(indParsed.parsed.inputEvidenceIds).toEqual([priceRecord.evidenceId]);

      const storedInd = repository.getEvidence(sessionId, indParsed.parsed.evidenceId as string);
      expect(storedInd?.kind).toBe("compute");
      expect(storedInd?.source).toBe("quant:indicators");

      // 3. Async quant_optimize_portfolio with two evidence references
      const peerCloses = closes.map((c, idx) =>
        Number((c * (1 + (idx % 4 === 0 ? 0.015 : -0.008))).toFixed(4)),
      );
      const peerRecord = repository.recordEvidence({
        sessionId,
        kind: "data",
        source: "yahoo:price_history",
        title: "Yahoo Price History: MSFT",
        asOf: "2026-01-15T00:00:00.000Z",
        summary: "60 daily closes for MSFT",
        rawPayload: {
          ticker: "MSFT",
          dates,
          closes: peerCloses,
          perYear: 252,
        },
      });

      const optRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 103,
        method: "tools/call",
        params: {
          name: "quant_optimize_portfolio",
          arguments: {
            series: [{ ref: priceRecord.evidenceId }, { ref: peerRecord.evidenceId }],
            method: "min_variance",
            maxWeight: 0.8,
          },
        },
      });
      expect(optRes.statusCode).toBe(200);
      const optParsed = parseToolResultText(optRes.json);
      expect(optParsed.isError).toBe(false);
      expect(Buffer.byteLength(optParsed.text, "utf8")).toBeLessThanOrEqual(MAX_MCP_PREVIEW_BYTES);
      expect(optParsed.parsed.kind).toBe("compute");
      expect(optParsed.parsed.source).toBe("quant:optimize");
      expect(optParsed.parsed.evidenceId).toMatch(/^ev_[0-9a-f]{8}$/);
      expect(optParsed.parsed.inputEvidenceIds).toEqual([
        priceRecord.evidenceId,
        peerRecord.evidenceId,
      ]);

      const storedOpt = repository.getEvidence(sessionId, optParsed.parsed.evidenceId as string);
      expect(storedOpt?.kind).toBe("compute");
      expect(storedOpt?.source).toBe("quant:optimize");
    } finally {
      await server.close();
    }
  });

  it("TC-P2-MCP-SKILL-01: use_skill loads built-in skills and aliases without writing evidence, and rejects unknown skills", async () => {
    const server = new AnchorMcpHttpServer({ repository });
    const { port } = await server.listen(0);
    const runId = server.registerRun(sessionId);

    try {
      // 1. Load built-in skill via `name`
      const dcfSkillRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 200,
        method: "tools/call",
        params: { name: "use_skill", arguments: { name: "dcf-valuation" } },
      });
      expect(dcfSkillRes.statusCode).toBe(200);
      const dcfSkill = parseToolResultText(dcfSkillRes.json);
      expect(dcfSkill.isError).toBe(false);
      expect(dcfSkill.parsed.id).toBe("dcf-valuation");
      expect(dcfSkill.parsed.group).toBe("Valuation");
      expect(Array.isArray(dcfSkill.parsed.recommendedTools)).toBe(true);
      expect(typeof dcfSkill.parsed.body).toBe("string");
      expect((dcfSkill.parsed.body as string).length).toBeGreaterThan(50);

      // 2. Resolve compatibility alias `equity-full-analysis` -> `full-analysis` via `skillId`
      const aliasSkillRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 201,
        method: "tools/call",
        params: { name: "use_skill", arguments: { skillId: "equity-full-analysis" } },
      });
      const aliasSkill = parseToolResultText(aliasSkillRes.json);
      expect(aliasSkill.isError).toBe(false);
      expect(aliasSkill.parsed.id).toBe("full-analysis");
      expect(typeof aliasSkill.parsed.body).toBe("string");

      // 3. Unknown skill returns structured isError with availableSkills list
      const unknownRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 202,
        method: "tools/call",
        params: { name: "use_skill", arguments: { name: "does-not-exist" } },
      });
      const unknownParsed = parseToolResultText(unknownRes.json);
      expect(unknownParsed.isError).toBe(true);
      expect(unknownParsed.parsed.code).toBe("SKILL_NOT_FOUND");
      expect(Array.isArray(unknownParsed.parsed.availableSkills)).toBe(true);
      expect((unknownParsed.parsed.availableSkills as string[]).length).toBe(16);

      // 4. use_skill must never write to evidence_records
      expect(repository.listEvidence(sessionId)).toHaveLength(0);
    } finally {
      await server.close();
    }
  });

  it("TC-P2-MCP-AGENT-01: allowDelegation=true exposes run_agent, invokes onRunAgent, validates role, and handles missing handler", async () => {
    const toolEvents: McpToolCalledEvent[] = [];
    const receivedRequests: RunAgentRequest[] = [];
    const server = new AnchorMcpHttpServer({
      repository,
      onToolCalled: (ev) => toolEvents.push(ev),
    });

    const { port } = await server.listen(0);
    const runId = server.registerRun(sessionId, { allowDelegation: true, turnId: "turn-1" });

    try {
      // 1. tools/list exposes run_agent when allowDelegation is true
      const listRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 300,
        method: "tools/list",
        params: {},
      });
      const tools = (
        (listRes.json?.result as { tools?: Array<{ name: string }> })?.tools ?? []
      ).map((t) => t.name);
      expect(tools).toContain("run_agent");
      expect(tools).toContain("use_skill");

      // 2. Without onRunAgent bound, calling run_agent returns clear error
      const unconfiguredRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 301,
        method: "tools/call",
        params: {
          name: "run_agent",
          arguments: { agent: "quant", task: "Check momentum" },
        },
      });
      const unconfiguredParsed = parseToolResultText(unconfiguredRes.json);
      expect(unconfiguredParsed.isError).toBe(true);
      expect(unconfiguredParsed.parsed.code).toBe("DELEGATION_UNAVAILABLE");

      // 3. Bind onRunAgent after construction via setOnRunAgent
      server.setOnRunAgent(async (req) => {
        receivedRequests.push(req);
        return {
          evidenceId: "ev_a1b2c3d4",
          agent: req.agent,
          label: "量化与技术研究",
          summary: "Momentum remains positive with RSI at 58.",
          report: "## Quant Summary\nRSI(14) = 58.2 [ev_11223344].",
          durationMs: 420,
        };
      });

      const okRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 302,
        method: "tools/call",
        params: {
          name: "run_agent",
          arguments: {
            agent: "quant",
            brief: "Analyze AAPL momentum and volatility",
            evidence: ["ev_11223344"],
          },
        },
      });
      const okParsed = parseToolResultText(okRes.json);
      expect(okParsed.isError).toBe(false);
      expect(okParsed.parsed.evidenceId).toBe("ev_a1b2c3d4");
      expect(okParsed.parsed.kind).toBe("agent_report");
      expect(okParsed.parsed.agent).toBe("quant");
      expect(okParsed.parsed.summary).toBe("Momentum remains positive with RSI at 58.");
      expect(okParsed.parsed.data).toContain("RSI(14) = 58.2");

      expect(receivedRequests).toHaveLength(1);
      expect(receivedRequests[0]).toEqual({
        runId,
        sessionId,
        turnId: "turn-1",
        agent: "quant",
        brief: "Analyze AAPL momentum and volatility",
        task: "Analyze AAPL momentum and volatility",
        evidenceIds: ["ev_11223344"],
      });

      const succeededEvent = toolEvents.find(
        (ev) => ev.toolName === "run_agent" && ev.status === "succeeded",
      );
      expect(succeededEvent?.evidenceId).toBe("ev_a1b2c3d4");
      expect(succeededEvent?.turnId).toBe("turn-1");

      // 4. Invalid specialist role & parameter boundaries are rejected without invoking onRunAgent
      const badRoleRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 303,
        method: "tools/call",
        params: {
          name: "run_agent",
          arguments: { agent: "hacker", task: "Do unauthorized work" },
        },
      });
      const badRoleParsed = parseToolResultText(badRoleRes.json);
      expect(badRoleParsed.isError).toBe(true);
      expect(badRoleParsed.parsed.code).toBe("INVALID_ARGUMENTS");

      const emptyBriefRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 304,
        method: "tools/call",
        params: {
          name: "run_agent",
          arguments: { agent: "equity", brief: "   " },
        },
      });
      const emptyBriefParsed = parseToolResultText(emptyBriefRes.json);
      expect(emptyBriefParsed.isError).toBe(true);
      expect(emptyBriefParsed.parsed.code).toBe("INVALID_ARGUMENTS");

      const longBriefRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 305,
        method: "tools/call",
        params: {
          name: "run_agent",
          arguments: { agent: "equity", brief: "a".repeat(4001) },
        },
      });
      const longBriefParsed = parseToolResultText(longBriefRes.json);
      expect(longBriefParsed.isError).toBe(true);
      expect(longBriefParsed.parsed.code).toBe("INVALID_ARGUMENTS");

      const tooManyEvRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 306,
        method: "tools/call",
        params: {
          name: "run_agent",
          arguments: {
            agent: "risk",
            brief: "Assess portfolio downside risk",
            evidence: [
              "ev_00000001",
              "ev_00000002",
              "ev_00000003",
              "ev_00000004",
              "ev_00000005",
              "ev_00000006",
              "ev_00000007",
              "ev_00000008",
              "ev_00000009",
            ],
          },
        },
      });
      const tooManyEvParsed = parseToolResultText(tooManyEvRes.json);
      expect(tooManyEvParsed.isError).toBe(true);
      expect(tooManyEvParsed.parsed.code).toBe("INVALID_ARGUMENTS");

      const badEvIdRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 307,
        method: "tools/call",
        params: {
          name: "run_agent",
          arguments: {
            agent: "macro",
            task: "Check yield curve",
            evidenceIds: ["not-a-valid-ev-id"],
          },
        },
      });
      const badEvIdParsed = parseToolResultText(badEvIdRes.json);
      expect(badEvIdParsed.isError).toBe(true);
      expect(badEvIdParsed.parsed.code).toBe("INVALID_EVIDENCE_ID");

      expect(receivedRequests).toHaveLength(1);

      // 5. Oversized specialist report (> 12 KB) is strictly truncated with get_evidence hint
      server.setOnRunAgent(async (req) => {
        receivedRequests.push(req);
        return {
          evidenceId: "ev_b2c3d4e5",
          agent: req.agent,
          label: "权益基本面研究",
          summary: "Full equity deep-dive report.",
          report: `# Equity Report\n${"Detailed analysis line. ".repeat(1000)}`,
          durationMs: 1200,
        };
      });

      const largeRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 308,
        method: "tools/call",
        params: {
          name: "run_agent",
          arguments: { agent: "equity", brief: "Write a comprehensive equity analysis" },
        },
      });
      const largeParsed = parseToolResultText(largeRes.json);
      expect(largeParsed.isError).toBe(false);
      expect(Buffer.byteLength(largeParsed.text, "utf8")).toBeLessThanOrEqual(
        MAX_MCP_PREVIEW_BYTES,
      );
      expect(largeParsed.parsed.truncated).toBe(true);
      expect(largeParsed.parsed.evidenceId).toBe("ev_b2c3d4e5");
      expect(String(largeParsed.parsed.hint)).toContain("get_evidence");
      expect(receivedRequests).toHaveLength(2);
    } finally {
      await server.close();
    }
  });

  it("TC-P2-MCP-AGENT-02: allowDelegation=false physically hides run_agent from tools/list and hard-rejects tools/call", async () => {
    let delegationCalls = 0;
    const server = new AnchorMcpHttpServer({
      repository,
      onRunAgent: async (req) => {
        delegationCalls += 1;
        return {
          evidenceId: "ev_deadbeef",
          agent: req.agent,
          label: "权益基本面研究",
          report: "Should never be reached",
        };
      },
    });
    const { port } = await server.listen(0);
    const planRunId = server.registerRun(sessionId, { allowDelegation: false });

    try {
      // 1. tools/list physically omits run_agent
      const listRes = await callMcpJsonRpc(port, planRunId, {
        jsonrpc: "2.0",
        id: 400,
        method: "tools/list",
        params: {},
      });
      expect(listRes.statusCode).toBe(200);
      const tools = (
        (listRes.json?.result as { tools?: Array<{ name: string }> })?.tools ?? []
      ).map((t) => t.name);
      expect(tools).not.toContain("run_agent");
      expect(tools).toContain("use_skill");
      expect(tools).toContain("quant_calc");

      // 2. Force-calling run_agent is physically rejected and never invokes onRunAgent
      const callRes = await callMcpJsonRpc(port, planRunId, {
        jsonrpc: "2.0",
        id: 401,
        method: "tools/call",
        params: {
          name: "run_agent",
          arguments: { agent: "equity", brief: "Bypass attempt in Plan/specialist mode" },
        },
      });
      expect(callRes.statusCode).toBe(200);
      const callParsed = parseToolResultText(callRes.json);
      expect(callParsed.isError).toBe(true);
      expect(callParsed.parsed.code).toBe("DELEGATION_DISABLED");
      const catalogRun = server.registerRun("catalog", {
        catalogOnly: true,
        allowDelegation: false,
        maxToolCalls: 0,
      });
      try {
        const listed = await callMcpJsonRpc(port, catalogRun, {
          jsonrpc: "2.0",
          id: 402,
          method: "tools/list",
          params: {},
        });
        expect(listed.json?.result).toEqual({ tools: [] });
        expect(server.hasListedTools(catalogRun)).toBe(true);
        for (const name of ["run_agent", "quant_calc"]) {
          const response = await callMcpJsonRpc(port, catalogRun, {
            jsonrpc: "2.0",
            id: 403,
            method: "tools/call",
            params: { name, arguments: {} },
          });
          expect(parseToolResultText(response.json).isError).toBe(true);
          expect(parseToolResultText(response.json).parsed.error).toContain(
            "Catalog probe forbids",
          );
        }
      } finally {
        expect(server.unregisterRun(catalogRun)).toBe(true);
      }
      expect(server.hasListedTools(catalogRun)).toBe(false);
      expect(delegationCalls).toBe(0);
    } finally {
      await server.close();
    }
  });
});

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
import { PassthroughMcpProxy, type UpstreamMcpClient } from "../src/mcp/passthrough-proxy.js";
import { DataSourceError } from "../src/mcp/providers/sec-edgar.js";
import {
  AnchorMcpHttpServer,
  MAX_MCP_PREVIEW_BYTES,
  type McpDataSourceErrorEvent,
  type McpToolCalledEvent,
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

      const listRes = await callMcpJsonRpc(port, runId, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      });
      expect(listRes.statusCode).toBe(200);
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
      expect(toolEvents.some((e) => e.status === "started")).toBe(true);
      expect(toolEvents.some((e) => e.status === "failed")).toBe(true);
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
});

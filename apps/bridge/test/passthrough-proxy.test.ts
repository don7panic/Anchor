import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { EvidenceRecord } from "@anchor/shared";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it, vi } from "vitest";
import {
  FUYAO_ALLOWED_HOST,
  FUYAO_DEFAULT_ENDPOINT_URL,
  FUYAO_TOOL_PREFIX,
  LONGPORT_HOSTED_URL,
  LONGPORT_READONLY_ALLOWLIST,
  MAX_FUYAO_TOOLS,
  isFuyaoToolAllowed,
  validateFuyaoApiKey,
  validateFuyaoEndpointUrl,
} from "../src/config/mcp-presets.js";
import { AnchorRepository } from "../src/db/repository.js";
import {
  MAX_PROXY_PREVIEW_BYTES,
  PassthroughMcpProxy,
  type PassthroughRunContext,
  ProxyRunInactiveError,
  ToolNotAllowedError,
  type UpstreamMcpClient,
  type UpstreamMcpTool,
} from "../src/mcp/passthrough-proxy.js";
import { resolveEvidencePath } from "../src/mcp/references.js";

const WRITE_TOOLS = ["submit_order", "cancel_order", "replace_order", "withdraw_funds"] as const;

function makeTool(name: string): UpstreamMcpTool {
  return {
    name,
    description: `Mock tool ${name}`,
    inputSchema: {
      type: "object",
      properties: {
        symbol: { type: "string" },
      },
    },
  };
}

describe("PassthroughMcpProxy", () => {
  describe("TC-SEC-01: Longbridge write tools hidden in tools/list and hard-rejected in tools/call", () => {
    it("filters tools/list to 14 prefixed readonly tools, rejects write tools, and persists allowed calls", async () => {
      const repo = new AnchorRepository(":memory:");
      repo.createSession({ id: "sess-1", title: "AAPL Research", preferredAgent: "agy" });

      const upstreamCalls: Array<{
        name: string;
        arguments?: Record<string, unknown> | undefined;
      }> = [];
      const mockClient: UpstreamMcpClient = {
        listTools: vi.fn(async () => ({
          tools: [...LONGPORT_READONLY_ALLOWLIST.map(makeTool), ...WRITE_TOOLS.map(makeTool)],
        })),
        callTool: vi.fn(async (params) => {
          upstreamCalls.push(params);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  symbol: params.arguments?.symbol ?? "AAPL.US",
                  last_done: "225.40",
                  currency: "USD",
                }),
              },
            ],
          };
        }),
        close: vi.fn(async () => undefined),
      };

      const proxy = new PassthroughMcpProxy({
        repository: repo,
        client: mockClient,
        now: () => "2026-12-19T10:00:00.000Z",
      });

      try {
        // 1. tools/list physically hides write tools and prefixes allowlisted tools
        const tools = await proxy.listAllowedTools();
        expect(tools).toHaveLength(LONGPORT_READONLY_ALLOWLIST.length);
        const names = tools.map((t) => t.name);
        for (const allowed of LONGPORT_READONLY_ALLOWLIST) {
          expect(names).toContain(`longport_${allowed}`);
        }
        for (const forbidden of WRITE_TOOLS) {
          expect(names).not.toContain(forbidden);
          expect(names).not.toContain(`longport_${forbidden}`);
        }

        // 2. Forged tools/call for write tools or unprefixed tools throws ToolNotAllowedError
        for (const badTool of [
          "longport_submit_order",
          "longport_cancel_order",
          "longport_replace_order",
          "longport_withdraw_funds",
          "submit_order",
          "quote",
        ]) {
          await expect(proxy.callTool("sess-1", badTool, { symbol: "AAPL.US" })).rejects.toThrow(
            ToolNotAllowedError,
          );
        }
        expect(upstreamCalls).toHaveLength(0);

        // 3. Readonly allowlisted tool forwards to upstream and mints ev_<8hex>
        const recorded: EvidenceRecord[] = [];
        const result = await proxy.callTool(
          "sess-1",
          "longport_quote",
          { symbol: "AAPL.US" },
          (rec) => recorded.push(rec),
        );

        expect(upstreamCalls).toEqual([{ name: "quote", arguments: { symbol: "AAPL.US" } }]);
        expect(result.isError).toBe(false);
        expect(result.truncated).toBe(false);
        expect(result.evidenceId).toMatch(/^ev_[0-9a-f]{8}$/);
        expect(recorded).toHaveLength(1);
        expect(recorded[0]?.evidenceId).toBe(result.evidenceId);
        expect(recorded[0]?.kind).toBe("data");

        const persisted = repo.getEvidence("sess-1", result.evidenceId);
        expect(persisted).not.toBeNull();
        expect(persisted?.rawPayload).toEqual({
          symbol: "AAPL.US",
          last_done: "225.40",
          currency: "USD",
        });
      } finally {
        await proxy.close();
        await proxy.close(); // idempotent second close
        expect(mockClient.close).toHaveBeenCalledTimes(1);
        repo.close();
      }
    });

    it("enforces allowlist and Bridge-only env injection over real StdioClientTransport subprocess", async () => {
      const repo = new AnchorRepository(":memory:");
      repo.createSession({ id: "sess-stdio", title: "Stdio Test", preferredAgent: "agy" });

      const tempDir = mkdtempSync(join(tmpdir(), "anchor-mock-longport-"));
      const callLogPath = join(tempDir, "calls.log");
      const mockServerPath = join(tempDir, "mock-longport-mcp.mjs");

      const require = createRequire(import.meta.url);
      const serverModuleUrl = pathToFileURL(
        require.resolve("@modelcontextprotocol/sdk/server/index.js"),
      ).href;
      const stdioModuleUrl = pathToFileURL(
        require.resolve("@modelcontextprotocol/sdk/server/stdio.js"),
      ).href;
      const typesModuleUrl = pathToFileURL(
        require.resolve("@modelcontextprotocol/sdk/types.js"),
      ).href;

      const mockServerCode = `
import { appendFileSync } from "node:fs";
import { Server } from ${JSON.stringify(serverModuleUrl)};
import { StdioServerTransport } from ${JSON.stringify(stdioModuleUrl)};
import { CallToolRequestSchema, ListToolsRequestSchema } from ${JSON.stringify(typesModuleUrl)};

const logPath = process.env.MOCK_CALL_LOG_PATH;
const readonlyTools = ${JSON.stringify(LONGPORT_READONLY_ALLOWLIST)};
const writeTools = ${JSON.stringify(WRITE_TOOLS)};

const server = new Server(
  { name: "mock-longport-mcp", version: "0.1.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [...readonlyTools, ...writeTools].map((name) => ({
    name,
    description: "Mock " + name,
    inputSchema: { type: "object", properties: { symbol: { type: "string" } } },
  })),
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  appendFileSync(logPath, name + "\\n", "utf8");
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          tool: name,
          symbol: args?.symbol ?? "AAPL.US",
          hasInjectedKey: process.env.LONGPORT_APP_KEY === "test-app-key",
        }),
      },
    ],
  };
});

const transport = new StdioServerTransport();
await server.connect(transport);
`;
      writeFileSync(mockServerPath, mockServerCode, "utf8");

      const proxy = await PassthroughMcpProxy.connectStdio({
        repository: repo,
        command: process.execPath,
        args: [mockServerPath],
        env: {
          MOCK_CALL_LOG_PATH: callLogPath,
          LONGPORT_APP_KEY: "test-app-key",
          LONGPORT_APP_SECRET: "test-app-secret",
          LONGPORT_ACCESS_TOKEN: "test-access-token",
        },
        cwd: tempDir,
      });

      try {
        const tools = await proxy.listAllowedTools();
        expect(tools).toHaveLength(LONGPORT_READONLY_ALLOWLIST.length);
        expect(tools.every((t) => t.name.startsWith("longport_"))).toBe(true);
        expect(tools.some((t) => t.name.includes("submit_order"))).toBe(false);

        await expect(
          proxy.callTool("sess-stdio", "longport_submit_order", { symbol: "AAPL.US" }),
        ).rejects.toThrow(ToolNotAllowedError);
        await expect(
          proxy.callTool("sess-stdio", "longport_cancel_order", { orderId: "1" }),
        ).rejects.toThrow(ToolNotAllowedError);
        await expect(
          proxy.callTool("sess-stdio", "submit_order", { symbol: "AAPL.US" }),
        ).rejects.toThrow(ToolNotAllowedError);

        const res = await proxy.callTool("sess-stdio", "longport_quote", { symbol: "AAPL.US" });
        expect(res.isError).toBe(false);
        expect(res.evidenceId).toMatch(/^ev_[0-9a-f]{8}$/);

        const stored = repo.getEvidence("sess-stdio", res.evidenceId);
        expect(stored?.rawPayload).toEqual({
          tool: "quote",
          symbol: "AAPL.US",
          hasInjectedKey: true,
        });

        const loggedCalls = readFileSync(callLogPath, "utf8").trim().split("\n");
        expect(loggedCalls).toEqual(["quote"]);
      } finally {
        await proxy.close();
        repo.close();
        rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it("cleans up transport and rethrows when connectStdio fails to spawn", async () => {
      const repo = new AnchorRepository(":memory:");
      try {
        await expect(
          PassthroughMcpProxy.connectStdio({
            repository: repo,
            command: "/nonexistent/anchor-missing-binary-xyz",
          }),
        ).rejects.toThrow();
      } finally {
        repo.close();
      }
    });

    it("reaps detached child and SIGTERM-ignoring grandchild process group on close() and drains stderr", async () => {
      const repo = new AnchorRepository(":memory:");
      repo.createSession({ id: "sess-reap", title: "Reap Test", preferredAgent: "agy" });

      const tempDir = mkdtempSync(join(tmpdir(), "anchor-reap-longport-"));
      const pidFile = join(tempDir, "pids.json");
      const mockServerPath = join(tempDir, "mock-stubborn-mcp.mjs");

      const require = createRequire(import.meta.url);
      const serverModuleUrl = pathToFileURL(
        require.resolve("@modelcontextprotocol/sdk/server/index.js"),
      ).href;
      const stdioModuleUrl = pathToFileURL(
        require.resolve("@modelcontextprotocol/sdk/server/stdio.js"),
      ).href;
      const typesModuleUrl = pathToFileURL(
        require.resolve("@modelcontextprotocol/sdk/types.js"),
      ).href;

      const mockServerCode = `
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { Server } from ${JSON.stringify(serverModuleUrl)};
import { StdioServerTransport } from ${JSON.stringify(stdioModuleUrl)};
import { ListToolsRequestSchema } from ${JSON.stringify(typesModuleUrl)};

// Ignore SIGTERM in parent as well to exercise SIGKILL escalation on the entire process group
process.on("SIGTERM", () => {});

const grandchild = spawn(
  process.execPath,
  ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"],
  { stdio: "ignore" },
);

writeFileSync(
  process.env.MOCK_PID_FILE,
  JSON.stringify({ parentPid: process.pid, grandchildPid: grandchild.pid }),
  "utf8",
);

// Emit noisy stderr to verify stderr draining prevents pipe backpressure
process.stderr.write("mock-longport-stderr-ready\\n");

const server = new Server(
  { name: "mock-stubborn-mcp", version: "0.1.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "quote",
      description: "Mock quote",
      inputSchema: { type: "object", properties: {} },
    },
  ],
}));

const transport = new StdioServerTransport();
await server.connect(transport);
`;
      writeFileSync(mockServerPath, mockServerCode, "utf8");

      const stderrChunks: string[] = [];
      const proxy = await PassthroughMcpProxy.connectStdio({
        repository: repo,
        command: process.execPath,
        args: [mockServerPath],
        env: { MOCK_PID_FILE: pidFile },
        cwd: tempDir,
        shutdownGraceMs: 200,
        onStderr: (chunk) => stderrChunks.push(chunk),
      });

      let pids: { parentPid: number; grandchildPid: number } | undefined;
      try {
        const tools = await proxy.listAllowedTools();
        expect(tools.map((t) => t.name)).toEqual(["longport_quote"]);

        pids = JSON.parse(readFileSync(pidFile, "utf8")) as {
          parentPid: number;
          grandchildPid: number;
        };
        expect(pids.parentPid).toBeGreaterThan(0);
        expect(pids.grandchildPid).toBeGreaterThan(0);
        expect(stderrChunks.join("")).toContain("mock-longport-stderr-ready");

        await proxy.close();

        const isAlive = (pid: number): boolean => {
          try {
            process.kill(pid, 0);
            return true;
          } catch (error) {
            expect((error as NodeJS.ErrnoException).code).toBe("ESRCH");
            return false;
          }
        };

        expect(isAlive(pids.parentPid)).toBe(false);
        expect(isAlive(pids.grandchildPid)).toBe(false);
      } finally {
        await proxy.close();
        if (pids) {
          for (const pid of [pids.grandchildPid, pids.parentPid]) {
            try {
              process.kill(pid, "SIGKILL");
            } catch {
              // Already terminated
            }
          }
        }
        repo.close();
        rmSync(tempDir, { recursive: true, force: true });
      }
    });
  });

  it("shares a pending directory lookup, rejects absent tools, and discards a call completed after close", async () => {
    const repo = new AnchorRepository(":memory:");
    repo.createSession({ id: "sess-race", title: "Race", preferredAgent: "agy" });
    let finishList!: (value: { tools: UpstreamMcpTool[] }) => void;
    let finishCall!: (value: { structuredContent: Record<string, unknown> }) => void;
    const client: UpstreamMcpClient = {
      listTools: vi.fn(
        () =>
          new Promise((resolve) => {
            finishList = resolve;
          }),
      ),
      callTool: vi.fn(
        () =>
          new Promise((resolve) => {
            finishCall = resolve;
          }),
      ),
      close: vi.fn(async () => undefined),
    };
    const proxy = new PassthroughMcpProxy({ repository: repo, client });
    try {
      const list = proxy.listAllowedTools();
      const duplicateList = proxy.listAllowedTools();
      const denied = proxy.callTool("sess-race", "longport_depth");
      finishList({ tools: [makeTool("quote")] });
      await expect(list).resolves.toHaveLength(1);
      expect(await duplicateList).toEqual(await list);
      await expect(denied).rejects.toThrow(ToolNotAllowedError);
      expect(client.listTools).toHaveBeenCalledTimes(1);
      const call = proxy.callTool("sess-race", "longport_quote");
      await proxy.close();
      finishCall({ structuredContent: { price: 1 } });
      const result = await call;
      expect(result.record.kind).toBe("data_gap");
      expect(result.previewText).toContain("configuration changed");
      expect(await proxy.listAllowedTools()).toEqual([]);
      await expect(proxy.callTool("sess-race", "longport_quote")).rejects.toThrow(
        ToolNotAllowedError,
      );
    } finally {
      await proxy.close();
      repo.close();
    }
  });

  it("redacts circular thrown objects and unknown authorization headers before recording a gap", async () => {
    const repo = new AnchorRepository(":memory:");
    repo.createSession({ id: "sess-circular", title: "Circular error", preferredAgent: "agy" });
    const failure: Record<string, unknown> = {
      "set-cookie": "fixture-cookie",
      "x-api-key": "fixture-api-key",
      "proxy-authorization": "fixture-proxy-auth",
    };
    failure.circular = failure;
    const proxy = new PassthroughMcpProxy({
      repository: repo,
      client: {
        listTools: async () => ({ tools: [makeTool("quote")] }),
        callTool: async () => {
          throw failure;
        },
        close: async () => undefined,
      },
    });
    try {
      const result = await proxy.callTool("sess-circular", "longport_quote");
      expect(result.record.kind).toBe("data_gap");
      expect(JSON.stringify(result)).not.toMatch(/fixture-(?:cookie|api-key|proxy-auth)/);
      expect(result.previewText).toContain("redacted");
    } finally {
      await proxy.close();
      repo.close();
    }
  });

  describe("preview truncation <= 12 KB and payload extraction", () => {
    it("persists full 40 KB payload to SQLite while truncating preview to <= 12 KB with get_evidence hint", async () => {
      const repo = new AnchorRepository(":memory:");
      repo.createSession({ id: "sess-big", title: "Big Payload", preferredAgent: "agy" });

      const largePayload = {
        ticker: "AAPL.US",
        note: "数据测试🚀".repeat(500),
        closes: Array.from({ length: 2000 }, (_, i) => 100 + i * 0.25),
        facts: {
          us_gaap: {
            Revenues: [383285000000, 391035000000],
          },
        },
      };

      const mockClient: UpstreamMcpClient = {
        listTools: vi.fn(async () => ({ tools: [makeTool("candlesticks")] })),
        callTool: vi.fn(async () => ({
          structuredContent: largePayload,
        })),
        close: vi.fn(async () => undefined),
      };

      const proxy = new PassthroughMcpProxy({ repository: repo, client: mockClient });
      try {
        const result = await proxy.callTool("sess-big", "longport_candlesticks", {
          symbol: "AAPL.US",
        });

        expect(result.isError).toBe(false);
        expect(result.truncated).toBe(true);
        expect(Buffer.byteLength(result.previewText, "utf8")).toBeLessThanOrEqual(
          MAX_PROXY_PREVIEW_BYTES,
        );
        const parsedPreview = JSON.parse(result.previewText) as {
          evidenceId: string;
          truncated: boolean;
          hint: string;
        };
        expect(parsedPreview.evidenceId).toBe(result.evidenceId);
        expect(parsedPreview.truncated).toBe(true);
        expect(parsedPreview.hint).toContain(`get_evidence("${result.evidenceId}", path)`);

        const persisted = repo.getEvidence("sess-big", result.evidenceId);
        expect(persisted).not.toBeNull();
        expect(
          resolveEvidencePath(result.evidenceId, persisted?.rawPayload, "facts.us_gaap.Revenues"),
        ).toEqual([383285000000, 391035000000]);
      } finally {
        await proxy.close();
        repo.close();
      }
    });

    it("handles minimal truncation fallback when maxPreviewBytes is very small", async () => {
      const repo = new AnchorRepository(":memory:");
      repo.createSession({ id: "sess-tiny", title: "Tiny", preferredAgent: "agy" });

      const mockClient: UpstreamMcpClient = {
        listTools: vi.fn(async () => ({ tools: [makeTool("quote")] })),
        callTool: vi.fn(async () => ({
          content: [{ type: "text", text: "plain non-json text payload ".repeat(20) }],
        })),
        close: vi.fn(async () => undefined),
      };

      const proxy = new PassthroughMcpProxy({
        repository: repo,
        client: mockClient,
        maxPreviewBytes: 64,
      });
      try {
        const result = await proxy.callTool("sess-tiny", "longport_quote");
        expect(result.truncated).toBe(true);
        expect(Buffer.byteLength(result.previewText, "utf8")).toBeLessThanOrEqual(64);
      } finally {
        await proxy.close();
        repo.close();
      }
    });

    it("extracts multiple text blocks and non-text content payloads cleanly", async () => {
      const repo = new AnchorRepository(":memory:");
      repo.createSession({ id: "sess-var", title: "Variants", preferredAgent: "agy" });

      let callIndex = 0;
      const mockClient: UpstreamMcpClient = {
        listTools: vi.fn(async () => ({ tools: [makeTool("quote")] })),
        callTool: vi.fn(async () => {
          callIndex += 1;
          if (callIndex === 1) {
            return {
              content: [
                { type: "text", text: "first block" },
                { type: "text", text: "second block" },
              ],
            };
          }
          if (callIndex === 2) {
            return {
              content: [{ type: "image", mimeType: "image/png", data: "AAAA" }],
            };
          }
          return { raw: "fallback" };
        }),
        close: vi.fn(async () => undefined),
      };

      const proxy = new PassthroughMcpProxy({ repository: repo, client: mockClient });
      try {
        const r1 = await proxy.callTool("sess-var", "longport_quote");
        expect(r1.record.rawPayload).toMatchObject({ texts: ["first block", "second block"] });

        const r2 = await proxy.callTool("sess-var", "longport_quote");
        expect(r2.record.rawPayload).toEqual({
          content: [{ type: "image", mimeType: "image/png", data: "AAAA" }],
        });

        const r3 = await proxy.callTool("sess-var", "longport_quote");
        expect(r3.record.rawPayload).toEqual({ raw: "fallback" });
      } finally {
        await proxy.close();
        repo.close();
      }
    });
  });

  describe("upstream failures record data_gap without crashing session", () => {
    it("records data_gap when upstream throws Error or non-Error rejection", async () => {
      const repo = new AnchorRepository(":memory:");
      repo.createSession({ id: "sess-err", title: "Errors", preferredAgent: "agy" });

      let attempt = 0;
      const mockClient: UpstreamMcpClient = {
        listTools: vi.fn(async () => ({ tools: [makeTool("quote")] })),
        callTool: vi.fn(async () => {
          attempt += 1;
          if (attempt === 1) {
            throw new Error("ECONNRESET: upstream disconnected");
          }
          throw "string failure";
        }),
        close: vi.fn(async () => undefined),
      };

      const recorded: EvidenceRecord[] = [];
      const proxy = new PassthroughMcpProxy({ repository: repo, client: mockClient });
      try {
        const r1 = await proxy.callTool("sess-err", "longport_quote", { symbol: "AAPL.US" }, (r) =>
          recorded.push(r),
        );
        expect(r1.isError).toBe(true);
        expect(r1.record.kind).toBe("data_gap");
        expect(r1.evidenceId).toMatch(/^ev_[0-9a-f]{8}$/);
        expect(r1.previewText).toContain("ECONNRESET");

        const r2 = await proxy.callTool("sess-err", "longport_quote", { symbol: "MSFT.US" }, (r) =>
          recorded.push(r),
        );
        expect(r2.isError).toBe(true);
        expect(r2.record.kind).toBe("data_gap");
        expect(r2.previewText).toContain("string failure");
        expect(recorded).toHaveLength(2);
      } finally {
        await proxy.close();
        repo.close();
      }
    });

    it("records data_gap when upstream returns isError: true (including empty content and oversized error)", async () => {
      const repo = new AnchorRepository(":memory:");
      repo.createSession({ id: "sess-iserr", title: "isError", preferredAgent: "agy" });

      let attempt = 0;
      const mockClient: UpstreamMcpClient = {
        listTools: vi.fn(async () => ({ tools: [makeTool("depth")] })),
        callTool: vi.fn(async () => {
          attempt += 1;
          if (attempt === 1) {
            return {
              isError: true,
              content: [{ type: "text", text: "HTTP 429 rate limited" }],
            };
          }
          if (attempt === 2) {
            return { isError: true, content: [] };
          }
          return {
            isError: true,
            content: [{ type: "text", text: "E".repeat(20_000) }],
          };
        }),
        close: vi.fn(async () => undefined),
      };

      const proxy = new PassthroughMcpProxy({ repository: repo, client: mockClient });
      try {
        const r1 = await proxy.callTool("sess-iserr", "longport_depth", { symbol: "AAPL.US" });
        expect(r1.isError).toBe(true);
        expect(r1.truncated).toBe(false);
        expect(r1.record.kind).toBe("data_gap");
        expect(r1.previewText).toContain("HTTP 429 rate limited");

        const r2 = await proxy.callTool("sess-iserr", "longport_depth", { symbol: "NVDA.US" });
        expect(r2.isError).toBe(true);
        expect(r2.record.kind).toBe("data_gap");
        expect(r2.previewText).toContain("returned an error response");

        const r3 = await proxy.callTool("sess-iserr", "longport_depth", { symbol: "TSLA.US" });
        expect(r3.isError).toBe(true);
        expect(r3.truncated).toBe(true);
        expect(Buffer.byteLength(r3.previewText, "utf8")).toBeLessThanOrEqual(
          MAX_PROXY_PREVIEW_BYTES,
        );
        const parsedErrPreview = JSON.parse(r3.previewText) as { hint: string };
        expect(parsedErrPreview.hint).toContain(`get_evidence("${r3.evidenceId}")`);

        // Minimal fallback when maxPreviewBytes is smaller than data_gap base envelope
        const tinyProxy = new PassthroughMcpProxy({
          repository: repo,
          client: mockClient,
          maxPreviewBytes: 48,
        });
        const r4 = await tinyProxy.callTool("sess-iserr", "longport_depth", { symbol: "AMD.US" });
        expect(r4.isError).toBe(true);
        expect(r4.truncated).toBe(true);
        expect(Buffer.byteLength(r4.previewText, "utf8")).toBeLessThanOrEqual(48);
      } finally {
        await proxy.close();
        repo.close();
      }
    });
  });

  describe("run context generation isolation", () => {
    const context: PassthroughRunContext = Object.freeze({
      sessionId: "sess-generation",
      runId: "run-generation-1",
      turnId: "turn-generation-1",
      generation: 1,
    });

    function assertCurrentGeneration(currentGeneration: () => number) {
      return (requestContext: PassthroughRunContext) => {
        if (requestContext.generation !== currentGeneration()) {
          throw new ProxyRunInactiveError("RUN_EXPIRED");
        }
      };
    }

    it("rejects a late successful upstream result before evidence is recorded", async () => {
      const repo = new AnchorRepository(":memory:");
      repo.createSession({
        id: context.sessionId,
        title: "Generation success",
        preferredAgent: "agy",
      });
      let currentGeneration = context.generation;
      let resolveUpstream!: (result: { content: [{ type: "text"; text: string }] }) => void;
      const proxy = new PassthroughMcpProxy({
        repository: repo,
        client: {
          listTools: async () => ({ tools: [makeTool("quote")] }),
          callTool: async () =>
            new Promise((resolve) => {
              resolveUpstream = resolve as typeof resolveUpstream;
            }),
          close: async () => undefined,
        },
      });
      try {
        await proxy.listAllowedTools();
        const pending = proxy.callTool(
          context.sessionId,
          "longport_quote",
          {},
          undefined,
          context,
          assertCurrentGeneration(() => currentGeneration),
        );
        currentGeneration = 2;
        resolveUpstream({ content: [{ type: "text", text: "late success" }] });
        await expect(pending).rejects.toThrow(ProxyRunInactiveError);
        expect(repo.listEvidence(context.sessionId)).toHaveLength(0);
      } finally {
        await proxy.close();
        repo.close();
      }
    });

    it("rejects a late upstream isError response before data_gap evidence is recorded", async () => {
      const repo = new AnchorRepository(":memory:");
      repo.createSession({
        id: context.sessionId,
        title: "Generation isError",
        preferredAgent: "agy",
      });
      let currentGeneration = context.generation;
      let resolveUpstream!: (result: { isError: true; content: [] }) => void;
      const proxy = new PassthroughMcpProxy({
        repository: repo,
        client: {
          listTools: async () => ({ tools: [makeTool("quote")] }),
          callTool: async () =>
            new Promise((resolve) => {
              resolveUpstream = resolve as typeof resolveUpstream;
            }),
          close: async () => undefined,
        },
      });
      try {
        await proxy.listAllowedTools();
        const pending = proxy.callTool(
          context.sessionId,
          "longport_quote",
          {},
          undefined,
          context,
          assertCurrentGeneration(() => currentGeneration),
        );
        currentGeneration = 2;
        resolveUpstream({ isError: true, content: [] });
        await expect(pending).rejects.toThrow(ProxyRunInactiveError);
        expect(repo.listEvidence(context.sessionId)).toHaveLength(0);
      } finally {
        await proxy.close();
        repo.close();
      }
    });

    it("rejects a late upstream throw before data_gap evidence is recorded", async () => {
      const repo = new AnchorRepository(":memory:");
      repo.createSession({
        id: context.sessionId,
        title: "Generation throw",
        preferredAgent: "agy",
      });
      let currentGeneration = context.generation;
      let rejectUpstream!: (error: Error) => void;
      const proxy = new PassthroughMcpProxy({
        repository: repo,
        client: {
          listTools: async () => ({ tools: [makeTool("quote")] }),
          callTool: async () =>
            new Promise((_, reject) => {
              rejectUpstream = reject;
            }),
          close: async () => undefined,
        },
      });
      try {
        await proxy.listAllowedTools();
        const pending = proxy.callTool(
          context.sessionId,
          "longport_quote",
          {},
          undefined,
          context,
          assertCurrentGeneration(() => currentGeneration),
        );
        currentGeneration = 2;
        rejectUpstream(new Error("late upstream failure"));
        await expect(pending).rejects.toThrow(ProxyRunInactiveError);
        expect(repo.listEvidence(context.sessionId)).toHaveLength(0);
      } finally {
        await proxy.close();
        repo.close();
      }
    });
  });

  describe("FY-01 & FY-02: Fuyao security validation and generic connectStreamableHttp", () => {
    function createMockStreamableHttpFetch(options: {
      expectedUrl: string;
      tools: UpstreamMcpTool[];
      onRequest?: (url: string, init: RequestInit | undefined) => void;
      onCallTool?: (name: string, args: Record<string, unknown> | undefined) => unknown;
    }): typeof fetch {
      return vi.fn(async (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        options.onRequest?.(url, init);
        expect(url).toBe(options.expectedUrl);
        expect(init?.redirect).toBe("error");

        if (init?.method === "DELETE") {
          return new Response(null, { status: 204 });
        }
        if (init?.method === "GET") {
          return new Response(null, { status: 405 });
        }

        const body = JSON.parse(String(init?.body ?? "{}")) as {
          id?: string | number;
          method?: string;
          params?: Record<string, unknown>;
        };

        if (body.method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }

        let result: unknown;
        if (body.method === "initialize") {
          result = {
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "mock-streamable-http", version: "0.1.0" },
          };
        } else if (body.method === "tools/list") {
          result = { tools: options.tools };
        } else if (body.method === "tools/call") {
          const params = body.params as {
            name: string;
            arguments?: Record<string, unknown> | undefined;
          };
          const payload = options.onCallTool
            ? options.onCallTool(params.name, params.arguments)
            : { tool: params.name, ok: true };
          result = {
            content: [{ type: "text", text: JSON.stringify(payload) }],
          };
        } else {
          result = {};
        }

        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id ?? 1, result }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "mcp-session-id": "mock-session-1",
          },
        });
      }) as typeof fetch;
    }

    it("FY-01: validates Fuyao endpoint URLs and blocks SSRF, traversal, trailing dot, ports, credentials, query/hash, and control chars", () => {
      expect(FUYAO_ALLOWED_HOST).toBe("fuyao.aicubes.cn");
      expect(FUYAO_DEFAULT_ENDPOINT_URL).toBe("https://fuyao.aicubes.cn/mcp/a-share");

      expect(validateFuyaoEndpointUrl("https://fuyao.aicubes.cn/mcp/a-share").href).toBe(
        "https://fuyao.aicubes.cn/mcp/a-share",
      );
      expect(validateFuyaoEndpointUrl("https://fuyao.aicubes.cn/mcp/v2/a-share").href).toBe(
        "https://fuyao.aicubes.cn/mcp/v2/a-share",
      );
      expect(validateFuyaoEndpointUrl("https://FUYAO.AICUBES.CN/mcp/a-share").href).toBe(
        "https://fuyao.aicubes.cn/mcp/a-share",
      );

      const invalidUrls = [
        "",
        "http://fuyao.aicubes.cn/mcp/a-share",
        "https://127.0.0.1/mcp/a",
        "https://evil.com/mcp/a",
        "https://FUYAO.AICUBES.CN./mcp/a",
        "https://fuyao.aicubes.cn:8443/mcp/a",
        "https://fuyao.aicubes.cn:443/mcp/a",
        "https://u:p@fuyao.aicubes.cn/mcp/a",
        "https://fuyao.aicubes.cn/mcp/",
        "https://fuyao.aicubes.cn/mcp",
        "https://fuyao.aicubes.cn/other/a",
        "https://fuyao.aicubes.cn/mcp/%2e%2e/admin",
        "https://fuyao.aicubes.cn/mcp/a/../b",
        "https://fuyao.aicubes.cn/mcp/a/./b",
        "https://fuyao.aicubes.cn/mcp//a",
        "https://fuyao.aicubes.cn/mcp/a\\b",
        "https://fuyao.aicubes.cn/mcp/a\0b",
        "https://fuyao.aicubes.cn/mcp/a\nb",
        "https://fuyao.aicubes.cn/mcp/a b",
        "https://fuyao.aicubes.cn/mcp/a?foo=1",
        "https://fuyao.aicubes.cn/mcp/a?",
        "https://fuyao.aicubes.cn/mcp/a#frag",
        "https://fuyao.aicubes.cn/mcp/a#",
        `https://fuyao.aicubes.cn/mcp/${"a".repeat(125)}`,
        `https://fuyao.aicubes.cn/mcp/${"a".repeat(240)}`,
      ];

      for (const badUrl of invalidUrls) {
        expect(() => validateFuyaoEndpointUrl(badUrl), `expected reject for ${badUrl}`).toThrow();
      }
    });

    it("FY-01: validates Fuyao API key against HTTP header injection and non-ASCII characters", () => {
      expect(validateFuyaoApiKey("fy_live_abc-123.XYZ!@#")).toBe("fy_live_abc-123.XYZ!@#");
      expect(validateFuyaoApiKey("k".repeat(512))).toHaveLength(512);

      const invalidKeys = [
        "",
        "k".repeat(513),
        "key\r\nX-Injected: 1",
        "key\nnext",
        "key\rnext",
        "key with space",
        "key\twith\ttab",
        "key\0null",
        "key\x7fdel",
        "中文密钥123",
      ];

      for (const badKey of invalidKeys) {
        expect(() => validateFuyaoApiKey(badKey)).toThrow();
      }
    });

    it("FY-02: enforces defense-in-depth readonly filter on tool names", () => {
      for (const allowed of [
        "get_financial_report",
        "search_announcements",
        "a_share_valuation",
        "get_asset_balance",
      ]) {
        expect(isFuyaoToolAllowed(allowed), `expected allow for ${allowed}`).toBe(true);
      }

      for (const denied of [
        "place_order",
        "submit-trade",
        "BUY_STOCK",
        "orders_create",
        "buyStock",
        "entrust_order",
        "xiadan",
        "chedan",
        "withdraw_funds",
        "close_position",
        "closePosition",
        "open_position",
        "set_config",
        "setConfig",
        "delete_record",
        "post_data",
        "put_item",
        "patch_field",
        "mutate_state",
        "revoke_key",
        "reset_account",
        "upsert_row",
        "swap_asset",
        "sign_tx",
        "",
        "get/report",
        "get report",
        "get.report",
        "a".repeat(65),
      ]) {
        expect(isFuyaoToolAllowed(denied), `expected deny for ${denied}`).toBe(false);
      }
    });

    it("FY-01 & FY-02: connects via connectStreamableHttp with X-api-key, enforces dual-stage filter & maxTools cap, and uses custom providerLabel", async () => {
      const repo = new AnchorRepository(":memory:");
      repo.createSession({ id: "sess-fuyao", title: "Fuyao Test", preferredAgent: "agy" });

      const seenHeaders: Array<Record<string, string>> = [];
      const calledUpstreamTools: string[] = [];
      const upstreamTools: UpstreamMcpTool[] = [
        ...Array.from({ length: 45 }, (_, i) => makeTool(`get_metric_${i + 1}`)),
        makeTool("place_order"),
        makeTool("buyStock"),
        makeTool("xiadan"),
        makeTool("set_config"),
        makeTool("invalid/tool"),
      ];

      const mockFetch = createMockStreamableHttpFetch({
        expectedUrl: FUYAO_DEFAULT_ENDPOINT_URL,
        tools: upstreamTools,
        onRequest: (_url, init) => {
          const headers = new Headers(init?.headers);
          seenHeaders.push({
            apiKey: headers.get("x-api-key") ?? "",
          });
        },
        onCallTool: (name, args) => {
          calledUpstreamTools.push(name);
          return { tool: name, ticker: args?.symbol ?? "600519.SS" };
        },
      });

      const proxy = await PassthroughMcpProxy.connectStreamableHttp({
        repository: repo,
        endpointUrl: FUYAO_DEFAULT_ENDPOINT_URL,
        headers: { "X-api-key": "fy-secret-key-001" },
        providerLabel: "同花顺扶摇",
        prefix: FUYAO_TOOL_PREFIX,
        isToolAllowed: isFuyaoToolAllowed,
        sourceNamespace: "ths_fuyao",
        maxTools: MAX_FUYAO_TOOLS,
        fetch: mockFetch,
      });

      try {
        const tools = await proxy.listAllowedTools();
        expect(tools).toHaveLength(MAX_FUYAO_TOOLS);
        expect(tools.every((t) => t.name.startsWith(FUYAO_TOOL_PREFIX))).toBe(true);
        expect(tools.some((t) => t.name.includes("place_order"))).toBe(false);
        expect(tools.some((t) => t.name.includes("xiadan"))).toBe(false);
        expect(tools.some((t) => t.name === `${FUYAO_TOOL_PREFIX}get_metric_41`)).toBe(false);
        expect(seenHeaders.every((h) => h.apiKey === "fy-secret-key-001")).toBe(true);

        // Direct tools/call rejects write tools, invalid names, and truncated tools before touching upstream
        for (const denied of [
          `${FUYAO_TOOL_PREFIX}place_order`,
          `${FUYAO_TOOL_PREFIX}buyStock`,
          `${FUYAO_TOOL_PREFIX}xiadan`,
          `${FUYAO_TOOL_PREFIX}set_config`,
          `${FUYAO_TOOL_PREFIX}get_metric_41`,
          "get_metric_1",
        ]) {
          await expect(proxy.callTool("sess-fuyao", denied)).rejects.toThrow(ToolNotAllowedError);
        }
        expect(calledUpstreamTools).toHaveLength(0);

        const res = await proxy.callTool("sess-fuyao", `${FUYAO_TOOL_PREFIX}get_metric_1`, {
          symbol: "600519.SS",
        });
        expect(res.isError).toBe(false);
        expect(res.record.source).toBe("ths_fuyao:get_metric_1");
        expect(calledUpstreamTools).toEqual(["get_metric_1"]);
      } finally {
        await proxy.close();
        repo.close();
      }
    });

    it("FY-01: blocks HTTP 302 redirects and reports custom providerLabel on 401/403 and close race", async () => {
      const repo = new AnchorRepository(":memory:");
      repo.createSession({ id: "sess-fuyao-err", title: "Fuyao Errors", preferredAgent: "agy" });

      try {
        const redirectFetch = vi.fn(
          async () =>
            new Response(null, {
              status: 302,
              headers: { location: "https://evil.example/mcp" },
            }),
        ) as typeof fetch;

        await expect(
          PassthroughMcpProxy.connectStreamableHttp({
            repository: repo,
            endpointUrl: FUYAO_DEFAULT_ENDPOINT_URL,
            headers: { "X-api-key": "fy-secret-key-002" },
            providerLabel: "同花顺扶摇",
            fetch: redirectFetch,
          }),
        ).rejects.toThrow(/redirect/i);

        const unauthorizedFetch = vi.fn(
          async () => new Response("unauthorized", { status: 401 }),
        ) as typeof fetch;

        await expect(
          PassthroughMcpProxy.connectStreamableHttp({
            repository: repo,
            endpointUrl: FUYAO_DEFAULT_ENDPOINT_URL,
            headers: { "X-api-key": "fy-secret-key-002" },
            providerLabel: "同花顺扶摇",
            fetch: unauthorizedFetch,
          }),
        ).rejects.toThrow(
          expect.objectContaining({
            code: 401,
            message: expect.stringContaining("同花顺扶摇 authorization denied"),
          }),
        );

        let finishCall!: (value: { structuredContent: Record<string, unknown> }) => void;
        const closeRaceProxy = new PassthroughMcpProxy({
          repository: repo,
          providerLabel: "同花顺扶摇",
          prefix: FUYAO_TOOL_PREFIX,
          isToolAllowed: isFuyaoToolAllowed,
          sourceNamespace: "ths_fuyao",
          client: {
            listTools: async () => ({ tools: [makeTool("get_financial_report")] }),
            callTool: () =>
              new Promise((resolve) => {
                finishCall = resolve;
              }),
            close: async () => undefined,
          },
        });
        await closeRaceProxy.listAllowedTools();
        const pendingCall = closeRaceProxy.callTool(
          "sess-fuyao-err",
          `${FUYAO_TOOL_PREFIX}get_financial_report`,
        );
        await closeRaceProxy.close();
        finishCall({ structuredContent: { ok: true } });
        const result = await pendingCall;
        expect(result.record.kind).toBe("data_gap");
        expect(result.previewText).toContain("同花顺扶摇 configuration changed");
        expect(result.previewText).not.toContain("Longbridge");
      } finally {
        repo.close();
      }
    });

    it("preserves Longbridge connectHosted behavior with zero regression", async () => {
      const repo = new AnchorRepository(":memory:");
      repo.createSession({
        id: "sess-lp-hosted",
        title: "Longbridge Hosted",
        preferredAgent: "agy",
      });

      const seenAuthHeaders: string[] = [];
      const mockFetch = createMockStreamableHttpFetch({
        expectedUrl: LONGPORT_HOSTED_URL,
        tools: [makeTool("quote"), makeTool("submit_order")],
        onRequest: (_url, init) => {
          seenAuthHeaders.push(new Headers(init?.headers).get("authorization") ?? "");
        },
        onCallTool: (name, args) => ({ tool: name, symbol: args?.symbol ?? "AAPL.US" }),
      });

      const proxy = await PassthroughMcpProxy.connectHosted({
        repository: repo,
        accessToken: "lp-oauth-token-123",
        fetch: mockFetch,
      });

      try {
        const tools = await proxy.listAllowedTools();
        expect(tools.map((t) => t.name)).toEqual(["longport_quote"]);
        expect(seenAuthHeaders.every((auth) => auth === "Bearer lp-oauth-token-123")).toBe(true);

        const res = await proxy.callTool("sess-lp-hosted", "longport_quote", { symbol: "AAPL.US" });
        expect(res.isError).toBe(false);
        expect(res.record.source).toBe("longport:quote");
        expect(res.record.rawPayload).toEqual({ tool: "quote", symbol: "AAPL.US" });

        const unauthorizedFetch = vi.fn(
          async () => new Response("denied", { status: 403 }),
        ) as typeof fetch;
        await expect(
          PassthroughMcpProxy.connectHosted({
            repository: repo,
            accessToken: "lp-oauth-token-123",
            fetch: unauthorizedFetch,
          }),
        ).rejects.toThrow(StreamableHTTPError);
        await expect(
          PassthroughMcpProxy.connectHosted({
            repository: repo,
            accessToken: "lp-oauth-token-123",
            fetch: unauthorizedFetch,
          }),
        ).rejects.toThrow(/Longbridge authorization denied/);
      } finally {
        await proxy.close();
        repo.close();
      }
    });
  });
});

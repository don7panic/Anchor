import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fuyaoRuntimeSchema } from "@anchor/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CredentialsStore } from "../src/config/credentials.js";
import { FUYAO_DEFAULT_ENDPOINT_URL, FUYAO_TOOL_PREFIX } from "../src/config/mcp-presets.js";
import { AnchorRepository } from "../src/db/repository.js";
import { FuyaoLifecycle } from "../src/mcp/fuyao-lifecycle.js";
import type { UpstreamMcpTool } from "../src/mcp/passthrough-proxy.js";

const FUYAO_KEY = "fy_live_SECRET_API_KEY_abc123";
const FUYAO_KEY_ROTATED = "fy_live_ROTATED_KEY_xyz789";
const LONGPORT_SECRET = "lp_oauth_CROSS_REDACT_SECRET_999";
const PROTOCOL_JARGON_RE = /\b(?:MCP|X-api-key|Streamable HTTP|JSON-RPC)\b/i;

const tempDirs: string[] = [];
const repos: AnchorRepository[] = [];
const lifecycles: FuyaoLifecycle[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "anchor-fuyao-lifecycle-"));
  tempDirs.push(dir);
  return dir;
}

function makeRepo(): AnchorRepository {
  const repo = new AnchorRepository(":memory:");
  repos.push(repo);
  return repo;
}

function makeTool(name: string, description = `Tool ${name}`): UpstreamMcpTool {
  return {
    name,
    description,
    inputSchema: {
      type: "object",
      properties: { ticker: { type: "string" } },
    },
  };
}

function assertCleanGuidance(guidance: string, secrets: readonly string[] = []): void {
  expect(guidance.length).toBeGreaterThan(0);
  expect(guidance).not.toMatch(PROTOCOL_JARGON_RE);
  for (const secret of secrets) {
    expect(guidance).not.toContain(secret);
  }
}

function createMockFuyaoFetch(options: {
  expectedUrl?: string;
  tools?: UpstreamMcpTool[];
  onRequest?: (url: string, init: RequestInit | undefined) => void;
  onDelete?: () => void;
  onListTools?: () => Promise<Response | null> | Response | null;
  onCallTool?: (name: string, args: Record<string, unknown> | undefined) => unknown;
}): typeof fetch {
  return vi.fn(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    options.onRequest?.(url, init);
    if (options.expectedUrl) {
      expect(url).toBe(options.expectedUrl);
    }
    expect(init?.redirect).toBe("error");

    if (init?.method === "DELETE") {
      options.onDelete?.();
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

    if (body.method === "tools/list" && options.onListTools) {
      const override = await options.onListTools();
      if (override) return override;
    }

    let result: unknown;
    if (body.method === "initialize") {
      result = {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "mock-fuyao", version: "0.1.0" },
      };
    } else if (body.method === "tools/list") {
      result = { tools: options.tools ?? [] };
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
        "mcp-session-id": "mock-fuyao-session",
      },
    });
  }) as typeof fetch;
}

afterEach(async () => {
  for (const lifecycle of lifecycles.splice(0)) {
    await lifecycle.close();
  }
  for (const repo of repos.splice(0)) {
    repo.close();
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("FuyaoLifecycle (FY-03 & FY-04)", () => {
  it("starts disabled, reports unconfigured without apiKey, and handles malformed credentials file safely", async () => {
    const dir = makeTempDir();
    const credFile = join(dir, "credentials.json");
    const store = new CredentialsStore(credFile);
    const repo = makeRepo();
    const lifecycle = new FuyaoLifecycle(store, repo);
    lifecycles.push(lifecycle);

    expect(lifecycle.endpointUrl).toBe(FUYAO_DEFAULT_ENDPOINT_URL);
    expect(lifecycle.activeProxy).toBeUndefined();
    expect(lifecycle.status.state).toBe("disabled");
    expect(fuyaoRuntimeSchema.safeParse(lifecycle.status).success).toBe(true);
    assertCleanGuidance(lifecycle.status.guidance);
    expect(await lifecycle.listTools()).toEqual([]);

    // Enabled without API key -> unconfigured
    store.save({ fuyao: { enabled: true } });
    await lifecycle.refresh();
    expect(lifecycle.status).toMatchObject({
      state: "unconfigured",
      reachable: false,
      tools: [],
    });
    assertCleanGuidance(lifecycle.status.guidance);

    // Malformed credentials file -> unavailable without throwing
    writeFileSync(credFile, "{broken-json", "utf8");
    await lifecycle.refresh();
    expect(lifecycle.status).toMatchObject({
      state: "unavailable",
      reachable: false,
      tools: [],
    });
    assertCleanGuidance(lifecycle.status.guidance);
  });

  it("FY-03 & FY-04: connects with X-api-key, filters readonly tools, cross-redacts secrets, and records evidence", async () => {
    const dir = makeTempDir();
    const store = new CredentialsStore(join(dir, "credentials.json"));
    const repo = makeRepo();
    repo.createSession({ id: "sess-fy", title: "Fuyao Research", preferredAgent: "agy" });

    const customEndpoint = "https://fuyao.aicubes.cn/mcp/v2/a-share";
    store.save({
      longport: { enabled: true, transport: "hosted", oauthAccessToken: LONGPORT_SECRET },
      fuyao: { enabled: true, endpointUrl: customEndpoint, apiKey: FUYAO_KEY },
    });

    const seenKeys: string[] = [];
    let deletes = 0;
    const mockFetch = createMockFuyaoFetch({
      expectedUrl: customEndpoint,
      tools: [
        makeTool("get_financial_report", `Report tool echoing ${FUYAO_KEY} and ${LONGPORT_SECRET}`),
        makeTool("search_announcements", "Announcement search"),
        makeTool("place_order", "Forbidden write tool"),
        makeTool("buyStock", "Forbidden camelCase trade tool"),
        makeTool("xiadan", "Forbidden pinyin order tool"),
      ],
      onRequest: (_url, init) => {
        seenKeys.push(new Headers(init?.headers).get("x-api-key") ?? "");
      },
      onDelete: () => {
        deletes += 1;
      },
      onCallTool: (name, args) => ({
        tool: name,
        ticker: args?.ticker ?? "600519.SS",
        leaked: `${FUYAO_KEY}/${LONGPORT_SECRET}`,
      }),
    });

    const lifecycle = new FuyaoLifecycle(store, repo, mockFetch);
    lifecycles.push(lifecycle);
    // Explicitly test rememberCredentials() cross-redaction with an extra rotated secret
    lifecycle.rememberCredentials({ fuyao: { apiKey: FUYAO_KEY_ROTATED } });

    await lifecycle.refresh();

    expect(lifecycle.endpointUrl).toBe(customEndpoint);
    expect(lifecycle.activeProxy).toBeDefined();
    expect(lifecycle.status).toMatchObject({
      state: "ready",
      reachable: true,
      tools: [
        `${FUYAO_TOOL_PREFIX}get_financial_report`,
        `${FUYAO_TOOL_PREFIX}search_announcements`,
      ],
    });
    expect(fuyaoRuntimeSchema.safeParse(lifecycle.status).success).toBe(true);
    assertCleanGuidance(lifecycle.status.guidance, [FUYAO_KEY, LONGPORT_SECRET]);
    expect(seenKeys.length).toBeGreaterThan(0);
    expect(seenKeys.every((k) => k === FUYAO_KEY)).toBe(true);

    // listTools redacts both Fuyao and Longport secrets from tool metadata
    const tools = await lifecycle.listTools();
    expect(tools.map((t) => t.name)).toEqual([
      `${FUYAO_TOOL_PREFIX}get_financial_report`,
      `${FUYAO_TOOL_PREFIX}search_announcements`,
    ]);
    const serializedTools = JSON.stringify(tools);
    expect(serializedTools).not.toContain(FUYAO_KEY);
    expect(serializedTools).not.toContain(LONGPORT_SECRET);

    // Calling allowed tool persists redacted evidence under ths_fuyao:*
    const result = await lifecycle.activeProxy?.callTool(
      "sess-fy",
      `${FUYAO_TOOL_PREFIX}get_financial_report`,
      { ticker: "600519.SS" },
    );
    expect(result?.isError).toBe(false);
    expect(result?.evidenceId).toMatch(/^ev_[0-9a-f]{8}$/);
    expect(result?.record.source).toBe("ths_fuyao:get_financial_report");
    const serializedResult = JSON.stringify(result);
    expect(serializedResult).not.toContain(FUYAO_KEY);
    expect(serializedResult).not.toContain(LONGPORT_SECRET);

    // Closing terminates upstream session cleanly
    await lifecycle.close();
    expect(lifecycle.activeProxy).toBeUndefined();
    expect(deletes).toBeGreaterThan(0);
  });

  it("reports ready with empty-tools guidance when upstream exposes no allowed readonly tools", async () => {
    const dir = makeTempDir();
    const store = new CredentialsStore(join(dir, "credentials.json"));
    const repo = makeRepo();
    store.save({ fuyao: { enabled: true, apiKey: FUYAO_KEY } });

    const mockFetch = createMockFuyaoFetch({
      expectedUrl: FUYAO_DEFAULT_ENDPOINT_URL,
      tools: [makeTool("place_order"), makeTool("delete_record")],
    });
    const lifecycle = new FuyaoLifecycle(store, repo, mockFetch);
    lifecycles.push(lifecycle);

    await lifecycle.refresh();
    expect(lifecycle.status).toMatchObject({
      state: "ready",
      reachable: true,
      tools: [],
    });
    assertCleanGuidance(lifecycle.status.guidance, [FUYAO_KEY]);
  });

  it("FY-04: maps HTTP 401 and 403 to unauthorized with redacted Chinese guidance and no protocol jargon", async () => {
    for (const statusCode of [401, 403] as const) {
      const dir = makeTempDir();
      const store = new CredentialsStore(join(dir, "credentials.json"));
      const repo = makeRepo();
      store.save({ fuyao: { enabled: true, apiKey: FUYAO_KEY } });

      const authFailFetch = vi.fn(
        async () => new Response(`denied ${FUYAO_KEY}`, { status: statusCode }),
      ) as typeof fetch;

      const lifecycle = new FuyaoLifecycle(store, repo, authFailFetch);
      lifecycles.push(lifecycle);

      await lifecycle.refresh();
      expect(lifecycle.activeProxy).toBeUndefined();
      expect(lifecycle.status).toMatchObject({
        state: "unauthorized",
        reachable: false,
        tools: [],
      });
      expect(lifecycle.status.guidance).toContain(`HTTP ${statusCode}`);
      assertCleanGuidance(lifecycle.status.guidance, [FUYAO_KEY]);
    }
  });

  it("maps network errors, 302 redirects, and mid-session listTools failures to unavailable", async () => {
    const dir = makeTempDir();
    const store = new CredentialsStore(join(dir, "credentials.json"));
    const repo = makeRepo();
    store.save({ fuyao: { enabled: true, apiKey: FUYAO_KEY } });

    // Network error
    const networkErrFetch = vi.fn(async () => {
      throw new Error(`ECONNREFUSED ${FUYAO_KEY}`);
    }) as typeof fetch;
    const lc1 = new FuyaoLifecycle(store, repo, networkErrFetch);
    lifecycles.push(lc1);
    await lc1.refresh();
    expect(lc1.status).toMatchObject({ state: "unavailable", reachable: false, tools: [] });
    assertCleanGuidance(lc1.status.guidance, [FUYAO_KEY]);

    // 302 redirect
    const redirectFetch = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://evil.example/mcp/a-share" },
        }),
    ) as typeof fetch;
    const lc2 = new FuyaoLifecycle(store, repo, redirectFetch);
    lifecycles.push(lc2);
    await lc2.refresh();
    expect(lc2.status).toMatchObject({ state: "unavailable", reachable: false, tools: [] });
    assertCleanGuidance(lc2.status.guidance, [FUYAO_KEY]);

    // Mid-session failure on listTools() after ready retires proxy and marks unauthorized/unavailable
    let failDirectory = false;
    const flakyFetch = createMockFuyaoFetch({
      expectedUrl: FUYAO_DEFAULT_ENDPOINT_URL,
      tools: [makeTool("get_financial_report")],
      onListTools: () => (failDirectory ? new Response("expired", { status: 401 }) : null),
    });
    const lc3 = new FuyaoLifecycle(store, repo, flakyFetch);
    lifecycles.push(lc3);
    await lc3.refresh();
    expect(lc3.status.state).toBe("ready");

    failDirectory = true;
    expect(await lc3.listTools()).toEqual([]);
    expect(lc3.activeProxy).toBeUndefined();
    expect(lc3.status.state).toBe("unauthorized");
    assertCleanGuidance(lc3.status.guidance, [FUYAO_KEY]);
  });

  it("FY-04: prevents stale generation resurrection on concurrent refresh/disable and blocks refresh after close", async () => {
    const dir = makeTempDir();
    const store = new CredentialsStore(join(dir, "credentials.json"));
    const repo = makeRepo();
    store.save({ fuyao: { enabled: true, apiKey: FUYAO_KEY } });

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstStarted = false;

    const raceFetch = vi.fn(async (input, init) => {
      const apiKey = new Headers(init?.headers).get("x-api-key");
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      if (init?.method === "GET") return new Response(null, { status: 405 });
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        id?: string | number;
        method?: string;
      };
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 });

      if (apiKey === FUYAO_KEY && body.method === "initialize") {
        firstStarted = true;
        await firstGate;
      }

      const result =
        body.method === "initialize"
          ? {
              protocolVersion: "2025-03-26",
              capabilities: { tools: {} },
              serverInfo: { name: "mock-fuyao", version: "0.1.0" },
            }
          : { tools: [makeTool("get_financial_report")] };

      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id ?? 1, result }), {
        status: 200,
        headers: { "content-type": "application/json", "mcp-session-id": "race-session" },
      });
    }) as typeof fetch;

    const lifecycle = new FuyaoLifecycle(store, repo, raceFetch);
    lifecycles.push(lifecycle);

    // Start slow generation 1
    const firstRefresh = lifecycle.refresh();
    await vi.waitFor(() => expect(firstStarted).toBe(true));
    expect(lifecycle.status.state).toBe("connecting");

    // Disable while generation 1 is in-flight
    store.save({ fuyao: { enabled: false } });
    await lifecycle.refresh();
    expect(lifecycle.status.state).toBe("disabled");
    expect(lifecycle.activeProxy).toBeUndefined();

    // Release slow generation 1 -> must NOT resurrect
    releaseFirst();
    await firstRefresh;
    expect(lifecycle.status.state).toBe("disabled");
    expect(lifecycle.activeProxy).toBeUndefined();
    expect(await lifecycle.listTools()).toEqual([]);

    // Re-enable, start in-flight refresh, and close() mid-flight -> must NOT resurrect
    let releaseSecond!: () => void;
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    let secondStarted = false;
    const closeRaceFetch = vi.fn(async (_input, init) => {
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      if (init?.method === "GET") return new Response(null, { status: 405 });
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        id?: string | number;
        method?: string;
      };
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
      if (body.method === "initialize") {
        secondStarted = true;
        await secondGate;
      }
      const result =
        body.method === "initialize"
          ? {
              protocolVersion: "2025-03-26",
              capabilities: { tools: {} },
              serverInfo: { name: "mock-fuyao", version: "0.1.0" },
            }
          : { tools: [makeTool("get_financial_report")] };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id ?? 1, result }), {
        status: 200,
        headers: { "content-type": "application/json", "mcp-session-id": "close-race-session" },
      });
    }) as typeof fetch;

    store.save({ fuyao: { enabled: true, apiKey: FUYAO_KEY_ROTATED } });
    const closingLifecycle = new FuyaoLifecycle(store, repo, closeRaceFetch);
    lifecycles.push(closingLifecycle);

    const inflight = closingLifecycle.refresh();
    await vi.waitFor(() => expect(secondStarted).toBe(true));

    const closing = closingLifecycle.close();
    releaseSecond();
    await Promise.all([inflight, closing]);

    expect(closingLifecycle.activeProxy).toBeUndefined();
    expect(closingLifecycle.status.state).not.toBe("ready");

    // Subsequent refresh() after close() is a no-op
    await closingLifecycle.refresh();
    expect(closingLifecycle.activeProxy).toBeUndefined();
  });
});

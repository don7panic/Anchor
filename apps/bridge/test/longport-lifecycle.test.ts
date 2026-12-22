import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { citationsOf } from "@anchor/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LONGPORT_HOSTED_URL } from "../src/config/mcp-presets.js";
import { type AnchorBridgeInstance, CredentialsStore, startAnchorBridge } from "../src/index.js";

const token = "FIXTURE-OAUTH-SECRET-abc123";
const oldToken = "FIXTURE-LEGACY-ACCESS-xyz987";
const appKey = "FIXTURE-APP-KEY";
const appSecret = "FIXTURE-APP-SECRET";
const secrets = [token, oldToken, appKey, appSecret, "UNKNOWN-COOKIE-SECRET"];
const quoteTool = {
  name: "quote",
  description: token,
  inputSchema: {
    type: "object",
    properties: { symbols: { type: "array", items: { type: "string" } } },
  },
};
const tool = (name: string) => ({ ...quoteTool, name });
const initialized = {
  protocolVersion: "2025-03-26",
  serverInfo: { name: "mock", version: "1" },
  capabilities: { tools: {} },
};
const roots: string[] = [];
const bridges: AnchorBridgeInstance[] = [];
function temp() {
  const dir = mkdtempSync(join(tmpdir(), "anchor-rp03a-test-"));
  roots.push(dir);
  return dir;
}
function assertSafe(value: unknown) {
  const serialized = JSON.stringify(value);
  for (const secret of secrets) expect(serialized).not.toContain(secret);
}
afterEach(async () => {
  for (const bridge of bridges.splice(0)) await bridge.close();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function launch(dir: string, longportFetch?: typeof fetch) {
  const bridge = await startAnchorBridge({
    port: 0,
    dbPath: join(dir, "data.sqlite"),
    credentialsPath: join(dir, "credentials.json"),
    discoveryHomeDir: dir,
    longportFetch,
    providers: { yahooQuote: async () => ({ price: 12, asOf: "2026-01-01T00:00:00Z" }) },
  });
  bridges.push(bridge);
  const auth = await fetch(`${bridge.baseUrl}/auth/session`, {
    method: "POST",
    headers: { Origin: bridge.baseUrl },
  });
  expect(auth.status).toBe(204);
  const cookie = auth.headers.get("set-cookie")?.split(";")[0] ?? "";
  const rest = async (path: string, method = "GET", body?: unknown) => {
    const response = await fetch(bridge.baseUrl + path, {
      method,
      headers: { Origin: bridge.baseUrl, Cookie: cookie, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    expect(response.status).toBe(200);
    return response.json();
  };
  const session = bridge.repository.createSession({
    id: "lp-session",
    title: "Mock Longbridge",
    preferredAgent: "agy",
  });
  const run = bridge.mcpServer.registerRun(session.id);
  const rpc = async (method: string, params = {}, runId = run) => {
    const response = await fetch(`${bridge.baseUrl}/mcp/${runId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    expect(response.status).toBe(200);
    return (await response.json()).result;
  };
  const list = () => rpc("tools/list");
  const call = (name: string, args = {}) => rpc("tools/call", { name, arguments: args });
  return { bridge, rest, rpc, list, call, session };
}

// Use the actual HTTP client and protocol against a loopback fixture; the injected fetch
// verifies every requested URL and header before routing to the test server.
describe("production Longbridge lifecycle", () => {
  it("connects hosted OAuth, intersects paginated tools, redacts successful and failed calls, and isolates auth/directory failure", async () => {
    const dir = temp();
    const store = new CredentialsStore(join(dir, "credentials.json"));
    store.save({
      oauthAccessToken: token,
      longport: {
        transport: "hosted",
        enabled: true,
        oauthAccessToken: token,
        appKey,
        appSecret,
        accessToken: oldToken,
      },
    });
    let authDenied = false;
    let directoryFailure = false;
    let callFailure: "none" | "result" | "params" | "throw" = "none";
    const calls: string[] = [];
    let deletes = 0;
    const upstream = createServer(async (req, res) => {
      expect(req.headers.authorization).toBe(`Bearer ${token}`);
      if (req.method === "DELETE") {
        deletes++;
        res.writeHead(204).end();
        return;
      }
      if (authDenied) {
        res.writeHead(401).end(token);
        return;
      }
      if (req.method === "GET") {
        res.writeHead(405).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const msg = JSON.parse(Buffer.concat(chunks).toString());
      if (msg.method === "notifications/initialized") {
        res.writeHead(202).end();
        return;
      }
      let result: unknown;
      if (msg.method === "initialize") result = initialized;
      else if (msg.method === "tools/list") {
        if (directoryFailure) {
          res.writeHead(500).end(token);
          return;
        }
        result = msg.params?.cursor
          ? { tools: [tool("depth"), tool("submit_order")] }
          : { tools: [quoteTool, tool("unknown_tool")], nextCursor: "second" };
      } else if (msg.method === "tools/call") {
        calls.push(msg.params.name);
        if (callFailure === "params") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              error: { code: -32602, message: `invalid parameters ${token}` },
            }),
          );
          return;
        }
        if (callFailure === "throw") {
          res.writeHead(500).end(token);
          return;
        }
        result = {
          isError: callFailure === "result",
          content: [
            {
              type: "text",
              text: JSON.stringify({
                last_done: "123.4",
                timestamp: "2026-01-01T00:00:00Z",
                message: [token, oldToken, appKey, appSecret].join("/"),
                cookie: "UNKNOWN-COOKIE-SECRET",
              }),
            },
          ],
        };
      }
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Mcp-Session-Id": "fixture-session",
      });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const endpoint = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
    try {
      const { bridge, rest, list, call, rpc, session } = await launch(dir, async (url, init) => {
        expect(String(url)).toBe(LONGPORT_HOSTED_URL);
        expect(init?.redirect).toBe("error");
        return fetch(endpoint, init);
      });
      await vi.waitFor(async () =>
        expect((await rest("/api/datasources")).longport.runtime.state).toBe("ready"),
      );
      const status = await rest("/api/preflight");
      expect(status.datasources.longport.runtime).toMatchObject({
        authentication: "authenticated",
        reachable: true,
        tools: ["longport_quote", "longport_depth"],
      });
      const catalog = await list();
      assertSafe(catalog);
      expect(catalog.tools.map((t: { name: string }) => t.name)).toContain("longport_quote");
      for (const denied of ["longport_submit_order", "longport_unknown_tool", "longport_trades"])
        expect((await call(denied)).isError).toBe(true);
      expect(calls).toEqual([]);
      const quote = await call("longport_quote", { symbols: ["AAPL.US"] });
      expect(quote.isError).toBeFalsy();
      const data = JSON.parse(quote.content[0].text);
      expect(data.data.last_done).toBe("123.4");
      expect(data.data.timestamp).toBe("2026-01-01T00:00:00Z");
      expect(data.asOf).not.toBe(data.data.timestamp);
      assertSafe(quote);
      const fetched = await call("get_evidence", { evidenceId: data.evidenceId });
      assertSafe(fetched);
      bridge.repository.createSession({ id: "other", title: "other", preferredAgent: "agy" });
      expect(
        (
          await rpc(
            "tools/call",
            { name: "get_evidence", arguments: { evidenceId: data.evidenceId } },
            bridge.mcpServer.registerRun("other"),
          )
        ).isError,
      ).toBe(true);
      const before = deletes;
      const secUpdate = await rest("/api/datasources", "PUT", {
        longport: { enabled: true },
      });
      expect(secUpdate.longport.runtime.state).toBe("ready");
      expect(deletes).toBe(before + 1);
      callFailure = "params";
      const parameterError = await call("longport_quote");
      expect(parameterError.isError).toBe(true);
      assertSafe(parameterError);
      expect((await rest("/api/datasources")).longport.runtime.state).toBe("ready");
      callFailure = "none";
      expect((await call("longport_quote")).isError).toBeFalsy();
      callFailure = "result";
      const error = await call("longport_depth", { authorization: token });
      expect(error.isError).toBe(true);
      assertSafe(error);
      callFailure = "throw";
      const thrown = await call("longport_quote");
      expect(thrown.isError).toBe(true);
      assertSafe(thrown);
      const evidence = bridge.repository.listEvidence(session.id);
      expect(evidence.map((e) => e.kind).sort()).toEqual([
        "data",
        "data_gap",
        "data_gap",
        "data_gap",
      ]);
      const markdown = `Quote [${data.evidenceId}]`;
      bridge.repository.saveReportSnapshot(session.id, {
        schemaVersion: 1,
        markdown,
        frozenEvidence: evidence,
        audit: citationsOf(markdown, evidence),
      });
      assertSafe(bridge.repository.getLatestReportSnapshot(session.id));
      assertSafe(bridge.repository.listEventsAfter(session.id));
      assertSafe(evidence);
      const detail = await rest(`/api/sessions/${session.id}`);
      assertSafe(detail);
      expect(detail.report.frozenEvidence).toHaveLength(4);
      expect(detail.evidence[0]).toBeDefined();
      expect((await list()).tools.map((t: { name: string }) => t.name)).not.toContain(
        "longport_quote",
      );
      callFailure = "none";
      const retry = await rest("/api/datasources", "PUT", { longport: { enabled: true } });
      expect(retry.longport.runtime.state).toBe("ready");
      directoryFailure = true;
      const failedList = await list();
      expect(failedList.tools.map((t: { name: string }) => t.name)).toEqual(
        expect.arrayContaining(["yahoo_quote", "quant_risk"]),
      );
      expect(failedList.tools.map((t: { name: string }) => t.name)).not.toContain("longport_quote");
      directoryFailure = false;
      authDenied = true;
      const unauthorized = await rest("/api/datasources", "PUT", { longport: { enabled: true } });
      expect(unauthorized.longport.runtime).toMatchObject({
        state: "unauthorized",
        authentication: "unauthorized",
        reachable: false,
        tools: [],
      });
      assertSafe(unauthorized);
      expect((await call("yahoo_quote", { ticker: "AAPL" })).isError).toBeFalsy();
      expect(deletes).toBeGreaterThan(0);
    } finally {
      await Promise.all(bridges.splice(0).map((bridge) => bridge.close()));
      upstream.closeAllConnections();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });

  it("never resurrects an old generation after concurrent token rotation and disable; rejects redirect", async () => {
    const dir = temp();
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = false;
    const { rest, list, call } = await launch(dir, async (url, init) => {
      expect(String(url)).toBe(LONGPORT_HOSTED_URL);
      expect(init?.redirect).toBe("error");
      const msg = JSON.parse(String(init?.body));
      if (new Headers(init?.headers).get("authorization") === `Bearer ${token}`) {
        started = true;
        await wait;
        return Response.json({ jsonrpc: "2.0", id: msg.id, result: initialized });
      }
        return new Response(null, { status: 302, headers: { location: "https://evil.invalid/" } });
    });
    const first = rest("/api/datasources", "PUT", {
      longport: { transport: "hosted", enabled: true, oauthAccessToken: token },
    });
    await vi.waitFor(() => expect(started).toBe(true));
    expect((await rest("/api/datasources")).longport.runtime.state).toBe("connecting");
    const rotated = await rest("/api/datasources", "PUT", {
      longport: { oauthAccessToken: oldToken },
    });
    expect(rotated.longport.runtime.state).toBe("unavailable");
    const disabled = await rest("/api/datasources", "PUT", { longport: { enabled: false } });
    expect(disabled.longport.runtime.state).toBe("disabled");
    release();
    await first;
    expect((await rest("/api/datasources")).longport.runtime.state).toBe("disabled");
    expect((await list()).tools.map((t: { name: string }) => t.name)).not.toContain(
      "longport_quote",
    );
    expect((await call("longport_quote")).isError).toBe(true);
  });

  it("imports legacy discovery, launches the actual stdio executable, rotates credentials and reaps children", async () => {
    const dir = temp();
    mkdirSync(join(dir, ".cursor"));
    const pidFile = join(dir, "pids");
    const config = {
      mcpServers: {
        "longport-mcp": {
          command: "longport-mcp",
          env: {
            LONGPORT_APP_KEY: appKey,
            LONGPORT_APP_SECRET: appSecret,
            LONGPORT_ACCESS_TOKEN: oldToken,
          },
        },
        "longbridge-unsafe": { url: `https://mcp.longportapp.com/mcp?token=${token}` },
      },
    };
    writeFileSync(join(dir, ".cursor/mcp.json"), JSON.stringify(config));
    const script = Buffer.from(
      JSON.stringify({
        initialized,
        pidFile,
        quoteTool: { ...quoteTool, description: oldToken },
        writeTool: tool("submit_order"),
      }),
    ).toString("base64");
    const executable = join(dir, "longport-mcp");
    writeFileSync(
      executable,
      `#!${process.execPath}\n${[
        'const fs = require("node:fs"); const readline = require("node:readline");',
        `const fixture = JSON.parse(Buffer.from("${script}", "base64").toString());`,
        'fs.appendFileSync(fixture.pidFile, String(process.pid) + "\\n");',
        "process.stderr.write(process.env.LONGPORT_ACCESS_TOKEN);",
        'readline.createInterface({ input: process.stdin }).on("line", line => {',
        "const msg = JSON.parse(line); if (msg.id === undefined) return;",
        'let result = msg.method === "initialize" ? fixture.initialized : msg.method === "tools/list" ? { tools: [fixture.quoteTool, fixture.writeTool] } : { content: [{ type: "text", text: JSON.stringify({ last_done: "42", echoed: process.env.LONGPORT_ACCESS_TOKEN, auth: Boolean(process.env.LONGPORT_APP_KEY && process.env.LONGPORT_APP_SECRET), hasOAuth: Boolean(process.env.LONGPORT_OAUTH_ACCESS_TOKEN) }) }] };',
        'process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n"); });',
      ].join("\n")}`,
      { mode: 0o700 },
    );
    vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
    const { bridge, rest, list, call } = await launch(dir);
    const discovered = await rest("/api/mcp/discover");
    assertSafe(discovered);
    const imported = await rest("/api/datasources/import-longport", "POST", {
      candidateId: "cursor:longport-mcp",
    });
    expect(imported.longport.runtime).toMatchObject({
      state: "ready",
      authentication: "unknown",
      tools: ["longport_quote"],
    });
    expect((await list()).tools.map((t: { name: string }) => t.name)).toContain("longport_quote");
    const result = await call("longport_quote");
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(result.content[0].text).data).toMatchObject({
      auth: true,
      hasOAuth: false,
      last_done: "42",
    });
    assertSafe(result);
    const rotated = await rest("/api/datasources", "PUT", { longport: { accessToken: token } });
    expect(rotated.longport.runtime.state).toBe("ready");
    expect((await call("longport_quote")).isError).toBeFalsy();
    assertSafe(bridge.repository.listEvidence("lp-session"));
    const pids = readFileSync(pidFile, "utf8").trim().split("\n").map(Number);
    expect(pids).toHaveLength(2);
    await bridge.close();
    for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow();
  });
});

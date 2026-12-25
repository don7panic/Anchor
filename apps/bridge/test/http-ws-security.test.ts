import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type WorkbenchEvent,
  cancelSessionResponseSchema,
  clarificationAnswerSchema,
  createSessionResponseSchema,
  createTurnResponseSchema,
  datasourceConfigSchema,
  listSessionsResponseSchema,
  listSkillsResponseSchema,
  preflightResponseSchema,
  resumeSessionResponseSchema,
  sessionDetailResponseSchema,
  wsServerFrameSchema,
} from "@anchor/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { LocalAgentProfile } from "../src/acp/agent-profiles.js";
import type { AcpRunResult, AcpSessionRunnerOptions } from "../src/acp/session-runner.js";
import { parseCliArgs } from "../src/cli.js";
import { type AnchorBridgeInstance, AnchorRepository, startAnchorBridge } from "../src/index.js";
import type { AcpSessionRunnerLike } from "../src/orchestrator/run-manager.js";
import type { MockAcpCapture } from "./mock-acp-agent.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MOCK_AGENT_PATH = path.resolve(__dirname, "./mock-acp-agent.ts");
const TSX_BIN_PATH = path.resolve(__dirname, "../../../node_modules/.bin/tsx");

interface RawHttpResponse {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function rawHttpRequest(options: {
  port: number;
  method?: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<RawHttpResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: options.port,
        method: options.method ?? "GET",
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

function extractCookiePair(setCookieHeader: string | string[] | undefined): string {
  const first = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  if (!first) {
    throw new Error("Missing Set-Cookie header");
  }
  return first.split(";")[0] as string;
}

function connectWsExpectReject(url: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    ws.once("open", () => {
      ws.close();
      reject(new Error("Expected WebSocket upgrade to be rejected, but it succeeded"));
    });
    ws.once("unexpected-response", (_req, res) => {
      resolve(res.statusCode ?? 0);
    });
    ws.once("error", () => {
      // Handled by unexpected-response
    });
  });
}

function connectWs(url: string, headers: Record<string, string>): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
    ws.once("unexpected-response", (_req, res) => {
      reject(new Error(`Unexpected WebSocket HTTP response: ${res.statusCode}`));
    });
  });
}

const TEST_PROFILES: LocalAgentProfile[] = [
  {
    id: "agy",
    name: "Test Antigravity",
    command: "agy",
    args: ["acp", "--stdio", "--sandbox"],
    mcpTransport: "http",
    quotaErrorPatterns: ["rate\\s*limit", "quota"],
    authenticatedHint: "Test agy hint",
  },
  {
    id: "codex",
    name: "Test Codex",
    command: "codex-acp",
    args: [],
    mcpTransport: "stdio",
    quotaErrorPatterns: ["rate\\s*limit", "quota"],
    authenticatedHint: "Test codex hint",
  },
];

describe("AnchorHttpWsServer security & integration (TC-SEC-02, TC-SEC-04)", () => {
  let tempDir: string;
  let dbPath: string;
  let credentialsPath: string;
  let webDistDir: string;
  let bridge: AnchorBridgeInstance | undefined;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), "anchor-http-ws-test-"));
    dbPath = path.join(tempDir, "anchor.db");
    const repo = new AnchorRepository(dbPath);
    repo.setEngineEnabled("agy", true);
    repo.db.close();
    credentialsPath = path.join(tempDir, "credentials.json");
    webDistDir = path.join(tempDir, "web-dist");
    mkdirSync(path.join(webDistDir, "assets"), { recursive: true });
    writeFileSync(
      path.join(webDistDir, "index.html"),
      "<!doctype html><html><body>Anchor Workbench</body></html>",
      "utf8",
    );
    writeFileSync(path.join(webDistDir, "assets", "app.js"), 'console.log("anchor-web");', "utf8");
    writeFileSync(path.join(tempDir, "secret.txt"), "TOP_SECRET_FILE", "utf8");
  });

  afterEach(async () => {
    if (bridge) {
      await bridge.close();
      bridge = undefined;
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("A03-A04: establishes sessions only from same-origin POST and isolates two ports", async () => {
    bridge = await startAnchorBridge({ port: 0, dbPath, credentialsPath, webDistDir });
    const first = bridge;
    const second = await startAnchorBridge({
      port: 0,
      dbPath: ":memory:",
      credentialsPath,
      webDistDir,
    });
    try {
      const request = (headers: Record<string, string>, method = "POST") =>
        rawHttpRequest({
          port: first.port,
          path: "/auth/session",
          method,
          headers,
        });
      const origin = { Origin: first.baseUrl };
      for (const headers of [
        {},
        { Origin: "null" },
        { Origin: "https://evil.example" },
        { Origin: second.baseUrl },
        { ...origin, Host: "evil.example" },
        { ...origin, "Sec-Fetch-Site": "same-site" },
        { ...origin, "Sec-Fetch-Site": "cross-site" },
        { ...origin, "Sec-Fetch-Mode": "navigate" },
        { ...origin, "Sec-Fetch-Dest": "document" },
        { ...origin, "Sec-Fetch-User": "?1" },
      ]) {
        const rejected = await request(headers);
        expect(rejected.statusCode).toBe(403);
        expect(rejected.headers["set-cookie"]).toBeUndefined();
      }
      for (const method of ["GET", "HEAD", "OPTIONS", "PUT"]) {
        const rejected = await request(origin, method);
        expect(rejected.statusCode).toBe(405);
        expect(rejected.headers["set-cookie"]).toBeUndefined();
      }
      const accepted = await request({
        ...origin,
        "Sec-Fetch-Site": "same-origin",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Dest": "empty",
      });
      expect(accepted.statusCode).toBe(204);
      expect(accepted.body).toBe("");
      expect(accepted.headers["cache-control"]).toBe("no-store");
      expect(accepted.headers["set-cookie"]?.[0]).toContain("HttpOnly; SameSite=Strict; Path=/");
      const firstCookie = extractCookiePair(accepted.headers["set-cookie"]);
      expect(extractCookiePair((await request(origin)).headers["set-cookie"])).toBe(firstCookie);
      const other = await rawHttpRequest({
        port: second.port,
        path: "/auth/session",
        method: "POST",
        headers: { Origin: second.baseUrl },
      });
      expect(other.statusCode).toBe(204);
      const secondCookie = extractCookiePair(other.headers["set-cookie"]);
      expect(firstCookie.split("=")[0]).not.toBe(secondCookie.split("=")[0]);
      const wrong = await rawHttpRequest({
        port: second.port,
        path: "/api/sessions",
        headers: { Cookie: firstCookie },
      });
      expect(wrong.statusCode).toBe(401);
      expect(wrong.headers["x-anchor-auth"]).toBe("session-required");
      for (const instance of [first, second]) {
        const response = await rawHttpRequest({
          port: instance.port,
          path: "/api/sessions",
          headers: { Cookie: [firstCookie, secondCookie].join("; ") },
        });
        expect(response.statusCode).toBe(200);
      }
    } finally {
      await second.close();
    }
  });

  it("TC-SEC-04: enforces 127.0.0.1 loopback, one-time Bootstrap Cookie, and Host/Origin anti-hijacking", async () => {
    bridge = await startAnchorBridge({
      port: 0,
      dbPath,
      credentialsPath,
      webDistDir,
      agentProfiles: TEST_PROFILES,
    });

    // 1. Strictly bound to 127.0.0.1
    expect(bridge.host).toBe("127.0.0.1");
    expect(bridge.port).toBeGreaterThan(0);
    expect(bridge.baseUrl).toBe(`http://127.0.0.1:${bridge.port}`);

    const validHost = `127.0.0.1:${bridge.port}`;
    const validOrigin = `http://${validHost}`;

    // 2. Unauthenticated GET /api/sessions -> 401
    const unauthApi = await rawHttpRequest({
      port: bridge.port,
      path: "/api/sessions",
      headers: { Host: validHost },
    });
    expect(unauthApi.statusCode).toBe(401);

    // 3. Unauthenticated WS /ws -> 401
    const unauthWsStatus = await connectWsExpectReject(`ws://${validHost}/ws`, {
      Host: validHost,
      Origin: validOrigin,
    });
    expect(unauthWsStatus).toBe(401);

    // 4. Invalid bootstrap token -> 401
    const badBootstrap = await rawHttpRequest({
      port: bridge.port,
      path: "/auth/bootstrap?token=00000000000000000000000000000000",
      headers: { Host: validHost },
    });
    expect(badBootstrap.statusCode).toBe(401);

    // 5. Valid one-time bootstrap -> 302 to / with HttpOnly; SameSite=Strict; Path=/
    const bootstrapRes = await rawHttpRequest({
      port: bridge.port,
      path: `/auth/bootstrap?token=${bridge.bootstrapToken}`,
      headers: { Host: validHost },
    });
    expect(bootstrapRes.statusCode).toBe(302);
    expect(bootstrapRes.headers.location).toBe("/");

    const rawSetCookie = Array.isArray(bootstrapRes.headers["set-cookie"])
      ? bootstrapRes.headers["set-cookie"][0]
      : bootstrapRes.headers["set-cookie"];
    expect(rawSetCookie).toBeDefined();
    expect(rawSetCookie).toContain(`anchor_sid_${bridge.port}=`);
    expect(rawSetCookie).toContain("HttpOnly");
    expect(rawSetCookie).toContain("SameSite=Strict");
    expect(rawSetCookie).toContain("Path=/");

    const cookieHeader = extractCookiePair(bootstrapRes.headers["set-cookie"]);

    // 6. Replaying the same bootstrap token -> 401
    const replayRes = await rawHttpRequest({
      port: bridge.port,
      path: `/auth/bootstrap?token=${bridge.bootstrapToken}`,
      headers: { Host: validHost },
    });
    expect(replayRes.statusCode).toBe(401);

    // 7. Valid Cookie accesses GET /api/sessions -> 200
    const okSessions = await rawHttpRequest({
      port: bridge.port,
      path: "/api/sessions",
      headers: { Host: validHost, Cookie: cookieHeader },
    });
    expect(okSessions.statusCode).toBe(200);
    expect(listSessionsResponseSchema.parse(JSON.parse(okSessions.body))).toEqual({
      sessions: [],
    });

    // 8. Valid Cookie + malicious Origin on HTTP POST & GET -> 403
    const evilOriginPost = await rawHttpRequest({
      port: bridge.port,
      method: "POST",
      path: "/api/sessions",
      headers: {
        Host: validHost,
        Origin: "https://evil.example",
        Cookie: cookieHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ prompt: "Analyze AAPL", agentId: "agy" }),
    });
    expect(evilOriginPost.statusCode).toBe(403);

    const evilOriginGet = await rawHttpRequest({
      port: bridge.port,
      method: "GET",
      path: "/api/sessions",
      headers: {
        Host: validHost,
        Origin: "https://evil.example",
        Cookie: cookieHeader,
      },
    });
    expect(evilOriginGet.statusCode).toBe(403);

    // 9. Non-GET request missing Origin header -> 403
    const missingOriginPost = await rawHttpRequest({
      port: bridge.port,
      method: "POST",
      path: "/api/sessions",
      headers: {
        Host: validHost,
        Cookie: cookieHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ prompt: "Analyze AAPL", agentId: "agy" }),
    });
    expect(missingOriginPost.statusCode).toBe(403);

    // 10. Valid Cookie + malicious Origin on WS /ws -> 403
    const evilOriginWsStatus = await connectWsExpectReject(`ws://${validHost}/ws`, {
      Host: validHost,
      Origin: "https://evil.example",
      Cookie: cookieHeader,
    });
    expect(evilOriginWsStatus).toBe(403);

    // 11. Valid Cookie + spoofed Host on HTTP & WS -> 403
    const spoofedHostHttp = await rawHttpRequest({
      port: bridge.port,
      path: "/api/sessions",
      headers: {
        Host: `evil.local:${bridge.port}`,
        Cookie: cookieHeader,
      },
    });
    expect(spoofedHostHttp.statusCode).toBe(403);

    const spoofedHostWsStatus = await connectWsExpectReject(`ws://${validHost}/ws`, {
      Host: `evil.local:${bridge.port}`,
      Origin: validOrigin,
      Cookie: cookieHeader,
    });
    expect(spoofedHostWsStatus).toBe(403);
  });

  it("TC-SEC-02: PUT /api/datasources writes 0600 file, GET masks secrets, and real Mock ACP run leaks zero secrets to child env or SQLite", async () => {
    const capturePath = path.join(tempDir, "mock-acp-capture.json");
    const mockAcpProfiles: LocalAgentProfile[] = [
      {
        id: "agy",
        name: "Mock Antigravity",
        command: TSX_BIN_PATH,
        args: [MOCK_AGENT_PATH],
        mcpTransport: "http",
        quotaErrorPatterns: ["rate\\s*limit", "quota"],
        authenticatedHint: "Mock agy hint",
      },
    ];

    bridge = await startAnchorBridge({
      port: 0,
      dbPath,
      credentialsPath,
      agentProfiles: mockAcpProfiles,
      providers: {
        yahooQuote: async (ticker) => ({
          ticker,
          price: 228.5,
          currency: "USD",
          asOf: "2026-12-19T12:00:00.000Z",
        }),
      },
    });

    const validHost = `127.0.0.1:${bridge.port}`;
    const validOrigin = `http://${validHost}`;
    const bootstrapRes = await rawHttpRequest({
      port: bridge.port,
      path: `/auth/bootstrap?token=${bridge.bootstrapToken}`,
      headers: { Host: validHost },
    });
    const cookieHeader = extractCookiePair(bootstrapRes.headers["set-cookie"]);

    const secretUserAgent = "AnchorResearchDesk/1.0 (secret-analyst@anchor.example)";
    const secretAppKey = "lp-app-key-987654321-secret";
    const secretAppSecret = "lp-app-secret-abcdefg-secret";
    const secretAccessToken = "lp-access-token-xyz123-secret";

    const putRes = await rawHttpRequest({
      port: bridge.port,
      method: "PUT",
      path: "/api/datasources",
      headers: {
        Host: validHost,
        Origin: validOrigin,
        Cookie: cookieHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        longport: {
          enabled: true,
          appKey: secretAppKey,
          appSecret: secretAppSecret,
          accessToken: secretAccessToken,
        },
      }),
    });
    expect(putRes.statusCode).toBe(200);

    // 1. Credentials file POSIX permissions must be 0600
    const mode = statSync(credentialsPath).mode & 0o777;
    expect(mode).toBe(0o600);

    // 2. GET /api/datasources must return masked config and ZERO plaintext substrings
    const getRes = await rawHttpRequest({
      port: bridge.port,
      method: "GET",
      path: "/api/datasources",
      headers: {
        Host: validHost,
        Cookie: cookieHeader,
      },
    });
    expect(getRes.statusCode).toBe(200);

    const parsed = datasourceConfigSchema.parse(JSON.parse(getRes.body));
    expect(parsed.yahoo.enabled).toBe(true);
    expect(parsed.longport.configured).toBe(true);
    expect(parsed.longport.masked).toBe("****");

    const secrets = [
      secretUserAgent,
      secretAppKey,
      secretAppSecret,
      secretAccessToken,
      "secret-analyst",
    ];
    for (const responseBody of [putRes.body, getRes.body]) {
      for (const secret of secrets) {
        expect(responseBody).not.toContain(secret);
      }
    }

    // 3. Start a real Mock ACP child process via POST /api/sessions and verify zero secret leakage
    const prevCapturePath = process.env.MOCK_ACP_CAPTURE_PATH;
    const prevLpKey = process.env.LONGPORT_APP_KEY;
    const prevLpSecret = process.env.LONGPORT_APP_SECRET;
    const prevLpToken = process.env.LONGPORT_ACCESS_TOKEN;

    process.env.MOCK_ACP_CAPTURE_PATH = capturePath;
    process.env.LONGPORT_APP_KEY = secretAppKey;
    process.env.LONGPORT_APP_SECRET = secretAppSecret;
    process.env.LONGPORT_ACCESS_TOKEN = secretAccessToken;

    let sessionId: string;
    try {
      const createRes = await rawHttpRequest({
        port: bridge.port,
        method: "POST",
        path: "/api/sessions",
        headers: {
          Host: validHost,
          Origin: validOrigin,
          Cookie: cookieHeader,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ticker: "AAPL",
          prompt: "Fetch AAPL quote and summarize",
          agentId: "agy",
        }),
      });
      expect(createRes.statusCode).toBe(201);
      sessionId = createSessionResponseSchema.parse(JSON.parse(createRes.body)).session.id;

      // Poll until the real Mock ACP run finishes
      const deadline = Date.now() + 10_000;
      let status = "RUNNING";
      while (Date.now() < deadline && status === "RUNNING") {
        await new Promise((resolve) => setTimeout(resolve, 50));
        status = bridge.repository.getSession(sessionId)?.status ?? "FAILED";
      }
      expect(status).toBe("COMPLETED");
    } finally {
      const restoreEnv = (key: string, prev: string | undefined) => {
        if (prev === undefined) {
          Reflect.deleteProperty(process.env, key);
        } else {
          process.env[key] = prev;
        }
      };
      restoreEnv("MOCK_ACP_CAPTURE_PATH", prevCapturePath);
      restoreEnv("LONGPORT_APP_KEY", prevLpKey);
      restoreEnv("LONGPORT_APP_SECRET", prevLpSecret);
      restoreEnv("LONGPORT_ACCESS_TOKEN", prevLpToken);
    }

    // 3a. ACP child process.env must contain ZERO Longbridge / SEC credential keys or values
    const rawCapture = readFileSync(capturePath, "utf8");
    const capture = JSON.parse(rawCapture) as MockAcpCapture;
    expect(capture.envKeys).not.toContain("LONGPORT_APP_KEY");
    expect(capture.envKeys).not.toContain("LONGPORT_APP_SECRET");
    expect(capture.envKeys).not.toContain("LONGPORT_ACCESS_TOKEN");
    for (const secret of secrets) {
      expect(rawCapture).not.toContain(secret);
    }

    // 3b. SQLite event_log, evidence_records, report_snapshots must all have data and ZERO secret matches
    const eventRows = bridge.repository.db
      .prepare("SELECT payload_json FROM event_log WHERE session_id = ?")
      .all(sessionId) as Array<{ payload_json: string }>;
    const evidenceRows = bridge.repository.db
      .prepare("SELECT title, summary, payload_json FROM evidence_records WHERE session_id = ?")
      .all(sessionId) as Array<{ title: string; summary: string; payload_json: string }>;
    const reportRows = bridge.repository.db
      .prepare("SELECT bundle_json FROM report_snapshots WHERE session_id = ?")
      .all(sessionId) as Array<{ bundle_json: string }>;

    expect(eventRows.length).toBeGreaterThan(0);
    expect(evidenceRows.length).toBeGreaterThan(0);
    expect(reportRows.length).toBeGreaterThan(0);

    const allSqliteText = [
      ...eventRows.map((row) => row.payload_json),
      ...evidenceRows.map((row) => `${row.title}\n${row.summary}\n${row.payload_json}`),
      ...reportRows.map((row) => row.bundle_json),
    ].join("\n");

    for (const secret of secrets) {
      expect(allSqliteText).not.toContain(secret);
    }
  });

  it("integrates REST API, WS lastSeq replay + live events, embedded MCP, and static SPA safely", async () => {
    let runCount = 0;
    let releaseSecondRun: (() => void) | undefined;

    const createRunner = (runnerOptions: AcpSessionRunnerOptions): AcpSessionRunnerLike => {
      runCount += 1;
      const invocation = runCount;
      let cancelled = false;
      return {
        async run(): Promise<AcpRunResult> {
          if (invocation === 1) {
            runnerOptions.callbacks?.onAgentDelta?.({
              stream: "message",
              text: "Drafting AAPL analysis...",
            });
            const sessionId =
              bridge.repository.listSessions().find((item) => item.status === "RUNNING")?.id ??
              "missing-fixture-session";
            const record = bridge.repository.recordEvidence({
              sessionId,
              kind: "data",
              source: "yahoo:quote",
              title: "Fixture quote",
              asOf: "2026-01-01",
              summary: "Fixture",
              rawPayload: { price: 100 },
              createdAt: "2026-01-01",
            });
            return {
              stopReason: "end_turn",
              finalMessage: `# AAPL Snapshot\n\nSolid cash flow. [${record.evidenceId}]`,
            };
          }
          await new Promise<void>((resolve) => {
            releaseSecondRun = resolve;
          });
          if (cancelled) {
            return { finalMessage: "" };
          }
          return { finalMessage: "# AAPL Resumed\n\nCompleted." };
        },
        async terminate(): Promise<void> {
          cancelled = true;
          releaseSecondRun?.();
        },
      };
    };

    // Pre-seed a zombie RUNNING session to verify startup reconciliation
    const seedRepo = new AnchorRepository(dbPath);
    const zombie = seedRepo.createSession({
      title: "Zombie Session",
      preferredAgent: "agy",
      status: "RUNNING",
    });
    seedRepo.close();

    bridge = await startAnchorBridge({
      port: 0,
      dbPath,
      credentialsPath,
      webDistDir,
      agentProfiles: TEST_PROFILES,
      detectAgents: () => [
        {
          id: "agy",
          name: "Test Antigravity",
          available: true,
          command: "agy",
          authenticatedHint: "Test agy hint",
        },
      ],
      createRunner,
    });
    expect(bridge.reconciledCount).toBe(1);
    expect(bridge.repository.getSession(zombie.id)?.status).toBe("INTERRUPTED");

    const validHost = `127.0.0.1:${bridge.port}`;
    const validOrigin = `http://${validHost}`;
    const bootstrapRes = await rawHttpRequest({
      port: bridge.port,
      path: `/auth/bootstrap?token=${bridge.bootstrapToken}`,
      headers: { Host: validHost },
    });
    const cookieHeader = extractCookiePair(bootstrapRes.headers["set-cookie"]);

    // 1. GET /api/preflight
    const preflightRes = await rawHttpRequest({
      port: bridge.port,
      path: "/api/preflight",
      headers: { Host: validHost, Cookie: cookieHeader },
    });
    expect(preflightRes.statusCode).toBe(200);
    const preflight = preflightResponseSchema.parse(JSON.parse(preflightRes.body));
    expect(preflight.agents).toHaveLength(1);
    expect(preflight.agents[0]?.available).toBe(true);
    expect(preflight.datasources.yahoo).toBe(true);

    // 2. POST /api/sessions -> 201 and runs to completion
    const createRes = await rawHttpRequest({
      port: bridge.port,
      method: "POST",
      path: "/api/sessions",
      headers: {
        Host: validHost,
        Origin: validOrigin,
        Cookie: cookieHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ticker: "AAPL",
        prompt: "Analyze AAPL fundamentals",
        agentId: "agy",
      }),
    });
    expect(createRes.statusCode).toBe(201);
    const created = createSessionResponseSchema.parse(JSON.parse(createRes.body));
    const sessionId = created.session.id;

    // Wait briefly for the mock runner to complete and persist the report snapshot
    await new Promise((resolve) => setTimeout(resolve, 60));

    // 3. GET /api/sessions/:id
    const detailRes = await rawHttpRequest({
      port: bridge.port,
      path: `/api/sessions/${sessionId}`,
      headers: { Host: validHost, Cookie: cookieHeader },
    });
    expect(detailRes.statusCode).toBe(200);
    const detail = sessionDetailResponseSchema.parse(JSON.parse(detailRes.body));
    expect(detail.session.status).toBe("COMPLETED");
    expect(detail.report?.markdown).toContain("AAPL Snapshot");
    expect((detail.events ?? []).length).toBeGreaterThanOrEqual(3);

    const allPriorEvents = detail.events ?? [];
    const cutoffSeq = allPriorEvents[0]?.seq ?? 0;

    // 4. WebSocket ping/pong + subscribe with lastSeq replay + live broadcast
    const ws = await connectWs(`ws://${validHost}/ws`, {
      Host: validHost,
      Origin: validOrigin,
      Cookie: cookieHeader,
    });

    const receivedEvents: WorkbenchEvent[] = [];
    let pongReceived = false;

    ws.on("message", (raw) => {
      const frame = wsServerFrameSchema.parse(JSON.parse(raw.toString()));
      if (frame.type === "pong") {
        pongReceived = true;
      } else {
        receivedEvents.push(frame.event);
      }
    });

    ws.send(JSON.stringify({ type: "ping" }));
    ws.send(JSON.stringify({ type: "subscribe", sessionId, lastSeq: cutoffSeq }));

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(pongReceived).toBe(true);
    expect(receivedEvents.length).toBe(allPriorEvents.length - 1);
    expect(receivedEvents.every((event) => event.seq > cutoffSeq)).toBe(true);

    // 5. POST /api/sessions/:id/resume -> live event pushed over WS, then cancel
    const resumeRes = await rawHttpRequest({
      port: bridge.port,
      method: "POST",
      path: `/api/sessions/${sessionId}/resume`,
      headers: {
        Host: validHost,
        Origin: validOrigin,
        Cookie: cookieHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ agentId: "codex" }),
    });
    expect(resumeRes.statusCode).toBe(200);
    const resumed = resumeSessionResponseSchema.parse(JSON.parse(resumeRes.body));
    expect(resumed.session.preferredAgent).toBe("codex");

    const cancelRes = await rawHttpRequest({
      port: bridge.port,
      method: "POST",
      path: `/api/sessions/${sessionId}/cancel`,
      headers: {
        Host: validHost,
        Origin: validOrigin,
        Cookie: cookieHeader,
      },
    });
    expect(cancelRes.statusCode).toBe(200);
    const cancelled = cancelSessionResponseSchema.parse(JSON.parse(cancelRes.body));
    expect(cancelled.cancelled).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 50));
    ws.close();

    // Verify monotonic sequence and live events received after replay
    const seqs = receivedEvents.map((e) => e.seq);
    expect(seqs.length).toBeGreaterThan(allPriorEvents.length - 1);
    for (let i = 1; i < seqs.length; i++) {
      expect(seqs[i] as number).toBeGreaterThan(seqs[i - 1] as number);
    }

    // 6. Embedded MCP routes (.well-known -> 404, /mcp/:runId with Origin or spoofed Host -> 403)
    const wellKnownRes = await rawHttpRequest({
      port: bridge.port,
      path: "/.well-known/oauth-protected-resource",
      headers: { Host: validHost },
    });
    expect(wellKnownRes.statusCode).toBe(404);

    const mcpOriginRes = await rawHttpRequest({
      port: bridge.port,
      method: "POST",
      path: "/mcp/0123456789abcdef0123456789abcdef",
      headers: {
        Host: validHost,
        Origin: validOrigin,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(mcpOriginRes.statusCode).toBe(403);

    const mcpSpoofedHostRes = await rawHttpRequest({
      port: bridge.port,
      method: "POST",
      path: "/mcp/0123456789abcdef0123456789abcdef",
      headers: {
        Host: `evil.local:${bridge.port}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(mcpSpoofedHostRes.statusCode).toBe(403);

    // 7. Static SPA serving + directory traversal protection
    const indexRes = await rawHttpRequest({
      port: bridge.port,
      path: "/",
      headers: { Host: validHost },
    });
    expect(indexRes.statusCode).toBe(200);
    expect(indexRes.body).toContain("Anchor Workbench");

    const assetRes = await rawHttpRequest({
      port: bridge.port,
      path: "/assets/app.js",
      headers: { Host: validHost },
    });
    expect(assetRes.statusCode).toBe(200);
    expect(assetRes.headers["content-type"]).toContain("text/javascript");
    expect(assetRes.body).toContain("anchor-web");

    const spaFallbackRes = await rawHttpRequest({
      port: bridge.port,
      path: "/sessions/some-spa-route",
      headers: { Host: validHost },
    });
    expect(spaFallbackRes.statusCode).toBe(200);
    expect(spaFallbackRes.body).toContain("Anchor Workbench");

    const traversalRes = await rawHttpRequest({
      port: bridge.port,
      path: "/%2e%2e/secret.txt",
      headers: { Host: validHost },
    });
    expect(traversalRes.statusCode).toBe(403);
    expect(traversalRes.body).not.toContain("TOP_SECRET_FILE");
  });

  it("parses CLI arguments cleanly and rejects invalid options", () => {
    expect(parseCliArgs([])).toEqual({
      port: 3847,
      noOpen: false,
      help: false,
    });

    expect(
      parseCliArgs(["--port", "0", "--db", "/tmp/test.db", "--web-dist=/tmp/dist", "--no-open"]),
    ).toEqual({
      port: 0,
      dbPath: "/tmp/test.db",
      webDistDir: "/tmp/dist",
      noOpen: true,
      help: false,
    });

    expect(() => parseCliArgs(["--port", "99999"])).toThrow(/Invalid --port/);
    expect(() => parseCliArgs(["--unknown"])).toThrow(/Unknown CLI argument/);
  });

  it("TC-P2-HTTP-01: enforces auth/origin on GET /api/skills & POST /api/sessions/:id/turns and supports multi-turn Plan -> Auto flow", async () => {
    let invocationCount = 0;
    let releaseTurn2: (() => void) | undefined;
    const capturedPrompts: string[] = [];

    const createRunner = (): AcpSessionRunnerLike => {
      invocationCount += 1;
      const current = invocationCount;
      let cancelled = false;
      return {
        async run(prompt: string): Promise<AcpRunResult> {
          capturedPrompts.push(prompt);
          if (current === 1) {
            return {
              stopReason: "end_turn",
              finalMessage: "# Research Plan\n\n1. Pull AAPL filings.\n2. Run DCF.",
            };
          }
          await new Promise<void>((resolve) => {
            releaseTurn2 = resolve;
          });
          if (cancelled) {
            return { finalMessage: "" };
          }
          const sessionId =
            bridge.repository.listSessions().find((item) => item.status === "RUNNING")?.id ??
            "missing-fixture-session";
          const record = bridge.repository.recordEvidence({
            sessionId,
            kind: "data",
            source: "yahoo:quote",
            title: "Fixture quote",
            asOf: "2026-01-01",
            summary: "Fixture",
            rawPayload: { price: 100 },
            createdAt: "2026-01-01",
          });
          return {
            stopReason: "end_turn",
            finalMessage: `# AAPL DCF Report\n\nValuation complete. [${record.evidenceId}]`,
          };
        },
        async terminate(): Promise<void> {
          cancelled = true;
          releaseTurn2?.();
        },
      };
    };

    bridge = await startAnchorBridge({
      port: 0,
      dbPath,
      credentialsPath,
      webDistDir,
      agentProfiles: TEST_PROFILES,
      createRunner,
    });

    const validHost = `127.0.0.1:${bridge.port}`;
    const validOrigin = `http://${validHost}`;

    // 1. Unauthenticated GET /api/skills and POST /api/sessions/:id/turns -> 401
    const unauthSkills = await rawHttpRequest({
      port: bridge.port,
      method: "GET",
      path: "/api/skills",
      headers: { Host: validHost },
    });
    expect(unauthSkills.statusCode).toBe(401);

    const unauthTurn = await rawHttpRequest({
      port: bridge.port,
      method: "POST",
      path: "/api/sessions/some-session/turns",
      headers: {
        Host: validHost,
        Origin: validOrigin,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ prompt: "Follow up" }),
    });
    expect(unauthTurn.statusCode).toBe(401);

    // 2. Bootstrap cookie exchange
    const bootstrapRes = await rawHttpRequest({
      port: bridge.port,
      path: `/auth/bootstrap?token=${bridge.bootstrapToken}`,
      headers: { Host: validHost },
    });
    expect(bootstrapRes.statusCode).toBe(302);
    const cookieHeader = extractCookiePair(bootstrapRes.headers["set-cookie"]);

    // 3. Cross-origin / missing-origin / spoofed-host protections -> 403
    const evilOriginSkills = await rawHttpRequest({
      port: bridge.port,
      method: "GET",
      path: "/api/skills",
      headers: {
        Host: validHost,
        Origin: "https://evil.example",
        Cookie: cookieHeader,
      },
    });
    expect(evilOriginSkills.statusCode).toBe(403);

    const missingOriginTurn = await rawHttpRequest({
      port: bridge.port,
      method: "POST",
      path: "/api/sessions/some-session/turns",
      headers: {
        Host: validHost,
        Cookie: cookieHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ prompt: "Follow up" }),
    });
    expect(missingOriginTurn.statusCode).toBe(403);

    // 4. Authenticated GET /api/skills -> 16 skills passing listSkillsResponseSchema
    const skillsRes = await rawHttpRequest({
      port: bridge.port,
      method: "GET",
      path: "/api/skills",
      headers: { Host: validHost, Cookie: cookieHeader },
    });
    expect(skillsRes.statusCode).toBe(200);
    const parsedSkills = listSkillsResponseSchema.parse(JSON.parse(skillsRes.body));
    expect(parsedSkills.skills).toHaveLength(16);
    expect(new Set(parsedSkills.skills.map((s) => s.group))).toEqual(
      new Set(["Companies", "Valuation", "Markets", "Risk"]),
    );

    // 5. POST /api/sessions with mode: "plan" -> 201 and completes Turn 1
    const createRes = await rawHttpRequest({
      port: bridge.port,
      method: "POST",
      path: "/api/sessions",
      headers: {
        Host: validHost,
        Origin: validOrigin,
        Cookie: cookieHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ticker: "AAPL",
        prompt: "Draft a research plan for AAPL",
        agentId: "agy",
        mode: "plan",
      }),
    });
    expect(createRes.statusCode).toBe(201);
    const created = createSessionResponseSchema.parse(JSON.parse(createRes.body));
    const sessionId = created.session.id;

    // Wait for Turn 1 to finish
    await new Promise((resolve) => setTimeout(resolve, 60));

    // 6. GET /api/sessions/:id returns turns[] with Turn 1 in plan mode
    const detail1Res = await rawHttpRequest({
      port: bridge.port,
      method: "GET",
      path: `/api/sessions/${sessionId}`,
      headers: { Host: validHost, Cookie: cookieHeader },
    });
    expect(detail1Res.statusCode).toBe(200);
    const detail1 = sessionDetailResponseSchema.parse(JSON.parse(detail1Res.body));
    expect(detail1.turns).toHaveLength(1);
    expect(detail1.turns?.[0]?.turnIndex).toBe(1);
    expect(detail1.turns?.[0]?.mode).toBe("plan");
    expect(detail1.turns?.[0]?.status).toBe("COMPLETED");
    expect(detail1.turns?.[0]?.report?.markdown).toContain("Research Plan");

    // 7. POST /api/sessions/:id/turns on unknown session -> 404
    const unknownTurnRes = await rawHttpRequest({
      port: bridge.port,
      method: "POST",
      path: "/api/sessions/non-existent-session/turns",
      headers: {
        Host: validHost,
        Origin: validOrigin,
        Cookie: cookieHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        prompt: "Run DCF",
        mode: "auto",
      }),
    });
    expect(unknownTurnRes.statusCode).toBe(404);

    // 8. POST /api/sessions/:id/turns (mode: "auto" + skillId) -> 202
    const turn2Res = await rawHttpRequest({
      port: bridge.port,
      method: "POST",
      path: `/api/sessions/${sessionId}/turns`,
      headers: {
        Host: validHost,
        Origin: validOrigin,
        Cookie: cookieHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        prompt: "Execute the research plan with DCF valuation",
        mode: "auto",
        skillId: "dcf-valuation",
      }),
    });
    expect(turn2Res.statusCode).toBe(202);
    const turn2 = createTurnResponseSchema.parse(JSON.parse(turn2Res.body));
    expect(turn2.session.id).toBe(sessionId);
    expect(turn2.turn.turnIndex).toBe(2);
    expect(turn2.turn.mode).toBe("auto");
    expect(turn2.turn.skillId).toBe("dcf-valuation");

    // 9. Concurrent POST /api/sessions/:id/turns while Turn 2 is active -> 409 Conflict
    const conflictRes = await rawHttpRequest({
      port: bridge.port,
      method: "POST",
      path: `/api/sessions/${sessionId}/turns`,
      headers: {
        Host: validHost,
        Origin: validOrigin,
        Cookie: cookieHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        prompt: "Conflicting concurrent turn",
        mode: "auto",
      }),
    });
    expect(conflictRes.statusCode).toBe(409);

    // 10. Release Turn 2 and verify GET /api/sessions/:id returns turns.length === 2
    releaseTurn2?.();
    await new Promise((resolve) => setTimeout(resolve, 60));

    const detail2Res = await rawHttpRequest({
      port: bridge.port,
      method: "GET",
      path: `/api/sessions/${sessionId}`,
      headers: { Host: validHost, Cookie: cookieHeader },
    });
    expect(detail2Res.statusCode).toBe(200);
    const detail2 = sessionDetailResponseSchema.parse(JSON.parse(detail2Res.body));
    expect(detail2.turns).toHaveLength(2);
    expect(detail2.turns?.[1]?.turnIndex).toBe(2);
    expect(detail2.turns?.[1]?.mode).toBe("auto");
    expect(detail2.turns?.[1]?.skillId).toBe("dcf-valuation");
    expect(detail2.turns?.[1]?.status).toBe("COMPLETED");
    expect(detail2.turns?.[1]?.report?.markdown).toContain("AAPL DCF Report");
    expect(capturedPrompts).toHaveLength(2);
  });

  it("POST /api/sessions/:id/clarifications/:turnId/answer answers a pending clarification", async () => {
    bridge = await startAnchorBridge({ port: 0, dbPath, credentialsPath, webDistDir });
    const validHost = `127.0.0.1:${bridge.port}`;
    const validOrigin = `http://${validHost}`;
    const bootstrapRes = await rawHttpRequest({
      port: bridge.port,
      path: `/auth/bootstrap?token=${bridge.bootstrapToken}`,
      headers: { Host: validHost },
    });
    const cookieHeader = extractCookiePair(bootstrapRes.headers["set-cookie"]);
    const session = bridge.repository.createSession({
      id: "clarification-http-session",
      title: "Clarification HTTP",
      preferredAgent: "agy",
    });
    const set = bridge.repository.createClarificationSet({
      sessionId: session.id,
      turnId: "clarification-http-turn",
      questions: [
        {
          id: "scope",
          prompt: "Which scope should the report use?",
          options: [
            { id: "us", label: "United States", custom: false },
            { id: "global", label: "Global", custom: false },
          ],
          allowCustom: false,
        },
      ],
      createdAt: new Date(Date.now() - 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });

    const response = await rawHttpRequest({
      port: bridge.port,
      method: "POST",
      path: `/api/sessions/${session.id}/clarifications/${set.turnId}/answer`,
      headers: {
        Host: validHost,
        Origin: validOrigin,
        Cookie: cookieHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        answerToTurnId: set.turnId,
        questionId: "scope",
        optionId: "global",
      }),
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      set,
      answer: clarificationAnswerSchema.parse({
        answerToTurnId: set.turnId,
        questionId: "scope",
        optionId: "global",
      }),
    });

    const events = bridge.repository.listEventsAfter(session.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "question.answered",
      sessionId: session.id,
      turnId: set.turnId,
      payload: { questionId: "scope" },
    });
  });

  it("GET /api/sessions/:id/clarifications/:turnId returns the clarification set", async () => {
    bridge = await startAnchorBridge({ port: 0, dbPath, credentialsPath, webDistDir });
    const validHost = `127.0.0.1:${bridge.port}`;
    const bootstrapRes = await rawHttpRequest({
      port: bridge.port,
      path: `/auth/bootstrap?token=${bridge.bootstrapToken}`,
      headers: { Host: validHost },
    });
    const cookieHeader = extractCookiePair(bootstrapRes.headers["set-cookie"]);
    const session = bridge.repository.createSession({
      id: "clarification-get-session",
      title: "Clarification GET",
      preferredAgent: "agy",
    });
    const set = bridge.repository.createClarificationSet({
      sessionId: session.id,
      turnId: "clarification-get-turn",
      questions: [
        {
          id: "scope",
          prompt: "Which scope should the report use?",
          options: [
            { id: "us", label: "United States", custom: false },
            { id: "global", label: "Global", custom: false },
          ],
          allowCustom: false,
        },
      ],
      createdAt: new Date(Date.now() - 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });

    const response = await rawHttpRequest({
      port: bridge.port,
      method: "GET",
      path: `/api/sessions/${session.id}/clarifications/${set.turnId}`,
      headers: { Host: validHost, Cookie: cookieHeader },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      ...set,
      status: "pending",
      answeredAt: null,
    });
  });

  it("GET clarification returns 404 for an unknown set", async () => {
    bridge = await startAnchorBridge({ port: 0, dbPath, credentialsPath, webDistDir });
    const validHost = `127.0.0.1:${bridge.port}`;
    const bootstrapRes = await rawHttpRequest({
      port: bridge.port,
      path: `/auth/bootstrap?token=${bridge.bootstrapToken}`,
      headers: { Host: validHost },
    });
    const cookieHeader = extractCookiePair(bootstrapRes.headers["set-cookie"]);
    const session = bridge.repository.createSession({
      id: "clarification-unknown-session",
      title: "Clarification Unknown",
      preferredAgent: "agy",
    });

    const response = await rawHttpRequest({
      port: bridge.port,
      method: "GET",
      path: `/api/sessions/${session.id}/clarifications/unknown-turn`,
      headers: { Host: validHost, Cookie: cookieHeader },
    });

    expect(response.statusCode).toBe(404);
    expect(JSON.parse(response.body)).toEqual({ error: "Clarification set not found" });
  });

  it("POST clarification answer rejects a path and body turn mismatch without consuming the set", async () => {
    bridge = await startAnchorBridge({ port: 0, dbPath, credentialsPath, webDistDir });
    const validHost = `127.0.0.1:${bridge.port}`;
    const validOrigin = `http://${validHost}`;
    const bootstrapRes = await rawHttpRequest({
      port: bridge.port,
      path: `/auth/bootstrap?token=${bridge.bootstrapToken}`,
      headers: { Host: validHost },
    });
    const cookieHeader = extractCookiePair(bootstrapRes.headers["set-cookie"]);
    const session = bridge.repository.createSession({
      id: "clarification-mismatch-session",
      title: "Clarification Mismatch",
      preferredAgent: "agy",
    });
    const set = bridge.repository.createClarificationSet({
      sessionId: session.id,
      turnId: "clarification-mismatch-turn",
      questions: [
        {
          id: "scope",
          prompt: "Which scope should the report use?",
          options: [
            { id: "us", label: "United States", custom: false },
            { id: "global", label: "Global", custom: false },
          ],
          allowCustom: false,
        },
      ],
      createdAt: new Date(Date.now() - 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });

    const response = await rawHttpRequest({
      port: bridge.port,
      method: "POST",
      path: `/api/sessions/${session.id}/clarifications/wrong-turn/answer`,
      headers: {
        Host: validHost,
        Origin: validOrigin,
        Cookie: cookieHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        answerToTurnId: set.turnId,
        questionId: "scope",
        optionId: "global",
      }),
    });

    expect(response.statusCode).toBe(400);
    expect(response.body).not.toContain("stack");
    expect(bridge.repository.getClarificationSet(session.id, set.turnId)?.status).toBe("pending");
  });

  it("GET /api/sessions/:id includes pendingClarification and POST .../answer supports batch answers on standalone IDLE fixtures without auto-resuming", async () => {
    bridge = await startAnchorBridge({ port: 0, dbPath, credentialsPath, webDistDir });
    const validHost = `127.0.0.1:${bridge.port}`;
    const validOrigin = `http://${validHost}`;
    const bootstrapRes = await rawHttpRequest({
      port: bridge.port,
      path: `/auth/bootstrap?token=${bridge.bootstrapToken}`,
      headers: { Host: validHost },
    });
    const cookieHeader = extractCookiePair(bootstrapRes.headers["set-cookie"]);
    const session = bridge.repository.createSession({
      id: "clarification-batch-http-session",
      title: "Clarification Batch HTTP",
      preferredAgent: "codex",
    });
    const set = bridge.repository.createClarificationSet({
      sessionId: session.id,
      turnId: "clarification-batch-turn",
      questions: [
        {
          id: "scope",
          prompt: "Which scope?",
          options: [
            { id: "us", label: "US", custom: false },
            { id: "global", label: "Global", custom: false },
          ],
          allowCustom: false,
        },
        {
          id: "horizon",
          prompt: "Which horizon?",
          options: [
            { id: "short", label: "Short", custom: false },
            { id: "long", label: "Long", custom: false },
          ],
          allowCustom: false,
        },
      ],
      createdAt: new Date(Date.now() - 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });

    const detailBefore = await rawHttpRequest({
      port: bridge.port,
      method: "GET",
      path: `/api/sessions/${session.id}`,
      headers: { Host: validHost, Cookie: cookieHeader },
    });
    expect(detailBefore.statusCode).toBe(200);
    expect(JSON.parse(detailBefore.body).pendingClarification).toEqual(set);

    const answerRes = await rawHttpRequest({
      port: bridge.port,
      method: "POST",
      path: `/api/sessions/${session.id}/clarifications/${set.turnId}/answer`,
      headers: {
        Host: validHost,
        Origin: validOrigin,
        Cookie: cookieHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        answerToTurnId: set.turnId,
        answers: [
          { questionId: "scope", optionId: "global" },
          { questionId: "horizon", optionId: "long" },
        ],
      }),
    });
    expect(answerRes.statusCode).toBe(200);
    const answerBody = JSON.parse(answerRes.body) as {
      set: unknown;
      answers: unknown[];
      resumed?: boolean;
    };
    expect(answerBody.set).toEqual(set);
    expect(answerBody.answers).toHaveLength(2);
    expect(answerBody.resumed).toBeUndefined();
    expect(bridge.runManager.isRunning(session.id)).toBe(false);

    const detailAfter = await rawHttpRequest({
      port: bridge.port,
      method: "GET",
      path: `/api/sessions/${session.id}`,
      headers: { Host: validHost, Cookie: cookieHeader },
    });
    expect(detailAfter.statusCode).toBe(200);
    expect(JSON.parse(detailAfter.body).pendingClarification).toBeNull();
  });
});

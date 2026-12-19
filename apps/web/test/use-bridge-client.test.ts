// @vitest-environment happy-dom
import {
  type CreateSessionRequest,
  type DatasourceConfig,
  type EvidenceRecord,
  type PreflightResponse,
  type ReportBundle,
  type ResearchSession,
  WORKBENCH_SCHEMA_VERSION,
  type WorkbenchEvent,
} from "@anchor/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BridgeApiError,
  type BridgeWebSocket,
  type WebSocketConstructor,
  createBridgeClient,
  resetBridgeClient,
  useBridgeClient,
} from "../src/composables/useBridgeClient.js";

class MockWebSocket implements BridgeWebSocket {
  static instances: MockWebSocket[] = [];

  readonly url: string;
  readyState = 0; // CONNECTING
  sentFrames: string[] = [];
  closed = false;

  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sentFrames.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3; // CLOSED
    this.onclose?.({ wasClean: true });
  }

  triggerOpen(): void {
    this.readyState = 1; // OPEN
    this.onopen?.({});
  }

  triggerEvent(event: WorkbenchEvent): void {
    this.onmessage?.({
      data: JSON.stringify({ type: "event", event }),
    });
  }

  triggerDrop(): void {
    this.readyState = 3;
    this.onclose?.({ wasClean: false });
  }
}

function makeResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("useBridgeClient", () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    resetBridgeClient();
    vi.useFakeTimers();
  });

  afterEach(() => {
    resetBridgeClient();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("uses globalThis.WebSocket constructor when WebSocketImpl is not injected", () => {
    vi.stubGlobal("WebSocket", MockWebSocket);
    const client = createBridgeClient();
    client.connect("sess_global_ws");

    expect(MockWebSocket.instances).toHaveLength(1);
    const socket = MockWebSocket.instances[0];
    expect(socket?.url.endsWith("/ws")).toBe(true);

    socket?.triggerOpen();
    expect(client.wsStatus.value).toBe("connected");
    expect(JSON.parse(socket?.sentFrames[0] ?? "{}")).toEqual({
      type: "subscribe",
      sessionId: "sess_global_ws",
      lastSeq: 0,
    });
  });

  it("provides singleton reactive state and supports resetBridgeClient()", () => {
    const a = useBridgeClient({
      WebSocketImpl: MockWebSocket as unknown as WebSocketConstructor,
    });
    const b = useBridgeClient();
    expect(a).toBe(b);

    resetBridgeClient();
    const c = useBridgeClient();
    expect(c).not.toBe(a);
  });

  it("TC-WEB-01: reconnects WebSocket with latest lastSeq, deduplicates replayed events, and drives timeline solely from WorkbenchEvent", () => {
    const sessionId = "sess_tc_web_01";
    const client = createBridgeClient({
      WebSocketImpl: MockWebSocket as unknown as WebSocketConstructor,
      reconnectBaseDelayMs: 50,
      reconnectMaxDelayMs: 200,
    });

    client.connect(sessionId);
    expect(MockWebSocket.instances).toHaveLength(1);
    const firstSocket = MockWebSocket.instances[0];
    expect(firstSocket).toBeDefined();
    expect(firstSocket?.url.endsWith("/ws")).toBe(true);

    firstSocket?.triggerOpen();
    expect(client.wsStatus.value).toBe("connected");
    expect(JSON.parse(firstSocket?.sentFrames[0] ?? "{}")).toEqual({
      type: "subscribe",
      sessionId,
      lastSeq: 0,
    });

    const ev1: WorkbenchEvent = {
      seq: 1,
      sessionId,
      timestamp: "2026-12-19T10:00:01Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "session.state",
      status: "RUNNING",
      agentId: "agy",
    };
    const ev2: WorkbenchEvent = {
      seq: 2,
      sessionId,
      timestamp: "2026-12-19T10:00:02Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "tool.called",
      toolName: "yahoo_quote",
      callId: "call_1",
      source: "Yahoo Finance",
      status: "succeeded",
      durationMs: 120,
      evidenceId: "ev_11111111",
    };

    firstSocket?.triggerEvent(ev1);
    firstSocket?.triggerEvent(ev2);

    expect(client.events.value.map((e) => e.seq)).toEqual([1, 2]);
    expect(client.lastSeq.value).toBe(2);
    expect(client.sessionStatus.value).toBe("RUNNING");
    expect(client.toolCalls.value).toHaveLength(1);

    // Simulate abrupt connection drop
    firstSocket?.triggerDrop();
    expect(client.wsStatus.value).toBe("reconnecting");

    // Advance timer to trigger reconnect
    vi.advanceTimersByTime(50);
    expect(MockWebSocket.instances).toHaveLength(2);
    const secondSocket = MockWebSocket.instances[1];
    expect(secondSocket).toBeDefined();

    secondSocket?.triggerOpen();
    expect(JSON.parse(secondSocket?.sentFrames[0] ?? "{}")).toEqual({
      type: "subscribe",
      sessionId,
      lastSeq: 2,
    });

    // Server replays duplicate seq=2 plus new seq=3 and seq=4
    const ev3: WorkbenchEvent = {
      seq: 3,
      sessionId,
      timestamp: "2026-12-19T10:00:03Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "evidence.recorded",
      evidenceId: "ev_11111111",
      kind: "data",
      source: "Yahoo Finance",
      title: "AAPL Quote",
      asOf: "2026-12-19T10:00:02Z",
      summary: "AAPL spot price 225.40 USD",
      url: "https://finance.yahoo.com/quote/AAPL",
    };
    const ev4: WorkbenchEvent = {
      seq: 4,
      sessionId,
      timestamp: "2026-12-19T10:00:04Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "agent.delta",
      stream: "message",
      // Must NOT be parsed into toolCalls even if text mentions tool names
      text: 'Calling tool.called {"toolName":"fake_shell_tool"} in raw stream.\n',
    };

    secondSocket?.triggerEvent(ev2); // duplicate seq=2
    secondSocket?.triggerEvent(ev3);
    secondSocket?.triggerEvent(ev4);

    expect(client.events.value.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(client.lastSeq.value).toBe(4);
    expect(client.toolCalls.value).toHaveLength(1);
    expect(client.toolCalls.value[0]?.toolName).toBe("yahoo_quote");
    expect(client.evidence.value).toHaveLength(1);
    expect(client.evidence.value[0]?.evidenceId).toBe("ev_11111111");
    expect(client.rawTrace.value).toContain("fake_shell_tool");
  });

  it("handles tool.called updates, tool.denied alerts, run.failed, run.completed, and out-of-order seq sorting", () => {
    const sessionId = "sess_events";
    const client = createBridgeClient({
      WebSocketImpl: MockWebSocket as unknown as WebSocketConstructor,
    });
    client.connect(sessionId);
    const socket = MockWebSocket.instances[0];
    socket?.triggerOpen();

    const bundle: ReportBundle = {
      schemaVersion: 1,
      sessionId,
      title: "AAPL Analysis",
      markdown: "Revenue grew [ev_aaaaaaaa].",
      frozenEvidence: [
        {
          evidenceId: "ev_aaaaaaaa",
          sessionId,
          kind: "data",
          source: "SEC EDGAR",
          title: "AAPL 10-K",
          url: "https://www.sec.gov/Archives/edgar/data/320193/aapl-10k.htm",
          asOf: "2026-12-19T10:00:00Z",
          summary: "FY2025 revenue summary",
          rawPayload: { revenue: 400000 },
          contentHash: "hash1",
          createdAt: "2026-12-19T10:00:00Z",
        },
      ],
      audit: {
        validCitations: ["ev_aaaaaaaa"],
        missingCitations: [],
        unusedEvidenceIds: [],
      },
      generatedAt: "2026-12-19T10:05:00Z",
    };

    // Deliver seq=3 before seq=2 to verify strict seq ordering
    socket?.triggerEvent({
      seq: 1,
      sessionId,
      timestamp: "2026-12-19T10:00:01Z",
      schemaVersion: 1,
      type: "tool.called",
      toolName: "sec_company_facts",
      callId: "c1",
      source: "SEC EDGAR",
      status: "started",
    });
    socket?.triggerEvent({
      seq: 3,
      sessionId,
      timestamp: "2026-12-19T10:00:03Z",
      schemaVersion: 1,
      type: "tool.denied",
      toolName: "bash",
      reason: "Native shell execution is blocked by permission gate",
    });
    socket?.triggerEvent({
      seq: 2,
      sessionId,
      timestamp: "2026-12-19T10:00:02Z",
      schemaVersion: 1,
      type: "tool.called",
      toolName: "sec_company_facts",
      callId: "c1",
      status: "succeeded",
      durationMs: 250,
      evidenceId: "ev_aaaaaaaa",
    });
    socket?.triggerEvent({
      seq: 4,
      sessionId,
      timestamp: "2026-12-19T10:00:04Z",
      schemaVersion: 1,
      type: "run.failed",
      errorCode: "ENGINE_QUOTA_OR_AUTH",
      message: "Subscription rate limit reached",
      guidance: "Switch engine to codex and resume",
      recoverable: true,
    });

    expect(client.events.value.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(client.toolCalls.value).toHaveLength(1);
    expect(client.toolCalls.value[0]?.status).toBe("succeeded");
    expect(client.toolCalls.value[0]?.source).toBe("SEC EDGAR");
    expect(client.deniedTools.value).toHaveLength(1);
    expect(client.deniedTools.value[0]?.toolName).toBe("bash");
    expect(client.runError.value?.errorCode).toBe("ENGINE_QUOTA_OR_AUTH");

    socket?.triggerEvent({
      seq: 5,
      sessionId,
      timestamp: "2026-12-19T10:05:00Z",
      schemaVersion: 1,
      type: "run.completed",
      bundle,
    });

    expect(client.sessionStatus.value).toBe("COMPLETED");
    expect(client.runError.value).toBeNull();
    expect(client.report.value?.title).toBe("AAPL Analysis");
    expect(client.evidence.value[0]?.rawPayload).toEqual({ revenue: 400000 });

    // Manual disconnect prevents further reconnect timers
    client.disconnect();
    expect(client.wsStatus.value).toBe("disconnected");
    vi.advanceTimersByTime(5000);
    expect(MockWebSocket.instances).toHaveLength(1);
  });

  it("performs same-origin REST requests for all Bridge endpoints and updates reactive state", async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];

    const session: ResearchSession = {
      id: "sess_1",
      title: "AAPL Deep Dive",
      ticker: "AAPL",
      status: "IDLE",
      preferredAgent: "agy",
      createdAt: "2026-12-19T10:00:00Z",
      updatedAt: "2026-12-19T10:00:00Z",
    };

    const preflightData: PreflightResponse = {
      agents: [{ id: "agy", name: "Antigravity", available: true, command: "agy" }],
      datasources: {
        yahoo: true,
        secEdgar: { configured: true, userAgentSet: true },
        longport: { configured: false },
      },
    };

    const datasourceData: DatasourceConfig = {
      yahoo: { enabled: true },
      secEdgar: { configured: true, userAgentSet: true, masked: "****" },
      longport: { enabled: false, configured: false, masked: "" },
    };

    const evidenceItem: EvidenceRecord = {
      evidenceId: "ev_1234abcd",
      sessionId: "sess_1",
      kind: "data",
      source: "Yahoo Finance",
      title: "AAPL Quote",
      asOf: "2026-12-19T10:00:00Z",
      summary: "Price 225",
      rawPayload: { price: 225 },
      contentHash: "abc",
      createdAt: "2026-12-19T10:00:00Z",
    };

    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });

      if (url === "/api/preflight") {
        return makeResponse(preflightData);
      }
      if (url === "/api/sessions" && init?.method === "GET") {
        return makeResponse({ sessions: [session] });
      }
      if (url === "/api/sessions" && init?.method === "POST") {
        return makeResponse({ session: { ...session, status: "RUNNING" } }, 201);
      }
      if (url === "/api/sessions/sess_1" && init?.method === "GET") {
        return makeResponse({
          session: { ...session, status: "COMPLETED" },
          report: null,
          evidence: [evidenceItem],
        });
      }
      if (url === "/api/sessions/sess_1/resume" && init?.method === "POST") {
        return makeResponse({
          session: { ...session, status: "RUNNING", preferredAgent: "codex" },
        });
      }
      if (url === "/api/sessions/sess_1/cancel" && init?.method === "POST") {
        return makeResponse({
          session: { ...session, status: "INTERRUPTED" },
          cancelled: true,
        });
      }
      if (url === "/api/datasources" && (init?.method === "GET" || init?.method === "PUT")) {
        return makeResponse(datasourceData);
      }
      return makeResponse({ message: "Not found" }, 404);
    });

    const client = createBridgeClient({
      fetchImpl,
      WebSocketImpl: MockWebSocket as unknown as WebSocketConstructor,
    });

    const pf = await client.fetchPreflight();
    expect(pf.agents[0]?.id).toBe("agy");
    expect(client.preflight.value).toEqual(preflightData);

    const listed = await client.listSessions();
    expect(listed).toHaveLength(1);

    const createReq: CreateSessionRequest = {
      ticker: "AAPL",
      prompt: "Analyze AAPL",
      agentId: "agy",
    };
    const created = await client.createSession(createReq);
    expect(created.status).toBe("RUNNING");

    const detail = await client.getSession("sess_1");
    expect(detail.evidence).toHaveLength(1);
    expect(client.evidence.value).toHaveLength(1);

    const resumed = await client.resumeSession("sess_1", "codex");
    expect(resumed.preferredAgent).toBe("codex");

    const cancelled = await client.cancelSession("sess_1");
    expect(cancelled.cancelled).toBe(true);
    expect(client.sessionStatus.value).toBe("INTERRUPTED");

    const ds = await client.getDatasources();
    expect(ds.secEdgar.userAgentSet).toBe(true);

    const updatedDs = await client.updateDatasources({
      secEdgar: { userAgent: "Researcher researcher@example.com" },
    });
    expect(updatedDs.secEdgar.masked).toBe("****");

    // Every REST call must enforce same-origin credentials
    for (const call of calls) {
      expect(call.init?.credentials).toBe("same-origin");
    }

    // Error response throws BridgeApiError and updates apiError
    await expect(client.getSession("missing_id")).rejects.toBeInstanceOf(BridgeApiError);
    expect(client.apiError.value).toBe("Not found");
    expect(client.authRequired.value).toBe(false);
  });

  it("tracks 401 authRequired state and clears it after successful authentication", async () => {
    let authed = false;
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (!authed) {
        return makeResponse({ error: "Unauthorized" }, 401);
      }
      if (url === "/api/preflight") {
        return makeResponse({
          agents: [{ id: "agy", name: "agy", available: true, command: "agy" }],
          datasources: {
            yahoo: true,
            secEdgar: { configured: false, userAgentSet: false },
            longport: { configured: false },
          },
        });
      }
      return makeResponse({ sessions: [] });
    });

    const client = createBridgeClient({
      fetchImpl,
      WebSocketImpl: MockWebSocket as unknown as WebSocketConstructor,
    });

    await expect(client.fetchPreflight()).rejects.toBeInstanceOf(BridgeApiError);
    expect(client.authRequired.value).toBe(true);

    authed = true;
    await client.fetchPreflight();
    expect(client.authRequired.value).toBe(false);
  });
});

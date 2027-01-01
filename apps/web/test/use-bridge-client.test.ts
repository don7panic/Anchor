// @vitest-environment happy-dom
import {
  type ClarificationSet,
  type CreateSessionRequest,
  type DatasourceConfig,
  type EvidenceRecord,
  type PreflightResponse,
  type ReportBundle,
  type ResearchSession,
  type SessionTurn,
  type SkillGroup,
  type SkillSummary,
  type ThesisRecord,
  WORKBENCH_SCHEMA_VERSION,
  type WorkbenchEvent,
} from "@anchor/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BridgeApiError,
  type BridgeWebSocket,
  LEGACY_TURN_KEY,
  type WebSocketConstructor,
  createBridgeClient,
  resetBridgeClient,
  useBridgeClient,
} from "../src/composables/useBridgeClient.js";
import { createAppRouter } from "../src/router.js";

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
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 204 })),
    );
  });

  afterEach(() => {
    resetBridgeClient();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("uses globalThis.WebSocket constructor when WebSocketImpl is not injected", async () => {
    vi.stubGlobal("WebSocket", MockWebSocket);
    const client = createBridgeClient();
    await client.connect("sess_global_ws");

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

  it("TC-WEB-01: reconnects WebSocket with latest lastSeq, deduplicates replayed events, and drives timeline solely from WorkbenchEvent", async () => {
    const sessionId = "sess_tc_web_01";
    const client = createBridgeClient({
      WebSocketImpl: MockWebSocket as unknown as WebSocketConstructor,
      reconnectBaseDelayMs: 50,
      reconnectMaxDelayMs: 200,
    });

    await client.connect(sessionId);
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
    await vi.advanceTimersByTimeAsync(50);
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

  it("handles tool.called updates, tool.denied alerts, run.failed, run.completed, and out-of-order seq sorting", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input) =>
        String(input) === "/auth/session"
          ? new Response(null, { status: 204 })
          : makeResponse({ message: "Not mocked" }, 404),
      ),
    );
    const sessionId = "sess_events";
    const client = createBridgeClient({
      WebSocketImpl: MockWebSocket as unknown as WebSocketConstructor,
    });
    await client.connect(sessionId);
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
          source: "Longbridge",
          title: "AAPL 10-K",
          url: "https://mcp.longbridge.cn/mcp",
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
      toolName: "longport_financial_report_key_metrics",
      callId: "c1",
      source: "Longbridge",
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
      toolName: "longport_financial_report_key_metrics",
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
    expect(client.toolCalls.value[0]?.source).toBe("Longbridge");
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
        longport: { configured: true },
      },
    };

    const datasourceData: DatasourceConfig = {
      yahoo: { enabled: true },
      longport: { enabled: true, configured: true, masked: "****" },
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
      if (url === "/auth/session") return new Response(null, { status: 204 });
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
    expect(ds.longport.configured).toBe(true);

    const updatedDs = await client.updateDatasources({
      longport: { userAgent: "Researcher researcher@example.com" },
    });
    expect(updatedDs.longport.masked).toBe("****");

    // Every REST call must enforce same-origin credentials
    for (const call of calls) {
      expect(call.init?.credentials).toBe("same-origin");
    }

    // Error response throws BridgeApiError and updates apiError
    await expect(client.getSession("missing_id")).rejects.toBeInstanceOf(BridgeApiError);
    expect(client.apiError.value).toBe("Not found");
    expect(client.connectionError.value).toBeNull();
  });

  it("establishes once, refreshes concurrent stale sessions once, and retries only pre-handler 401", async () => {
    let established = 0;
    let stale = false;
    let rejectAgain = false;
    let writes = 0;
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/auth/session") {
        expect(init?.method).toBe("POST");
        established++;
        stale = false;
        return new Response(null, { status: 204 });
      }
      if (init?.method === "POST") writes++;
      if (stale || rejectAgain)
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { "X-Anchor-Auth": "session-required" },
        });
      if (init?.method === "POST")
        return makeResponse({ error: "Engine authorization failed" }, 401);
      return makeResponse({ sessions: [] });
    });
    const client = createBridgeClient({ fetchImpl });
    await Promise.all([client.listSessions(), client.listSessions()]);
    expect(established).toBe(1);
    stale = true;
    await Promise.all([client.listSessions(), client.listSessions()]);
    expect(established).toBe(2);
    const request = { prompt: "Research", agentId: "codex" } as const;
    stale = true;
    await expect(client.createSession(request)).rejects.toMatchObject({ status: 401 });
    expect(established).toBe(3);
    expect(writes).toBe(2);
    expect(client.connectionError.value).toBeNull();
    rejectAgain = true;
    await expect(client.createSession(request)).rejects.toMatchObject({ status: 401 });
    expect(established).toBe(4);
    expect(writes).toBe(4);
    expect(client.connectionError.value).not.toBeNull();
  });

  it("does not replay a write on network failure and can establish again on the next request", async () => {
    let writes = 0;
    let established = 0;
    const client = createBridgeClient({
      fetchImpl: async (input, init) => {
        if (String(input) === "/auth/session") {
          established++;
          return new Response(null, { status: 204 });
        }
        if (init?.method === "POST") {
          writes++;
          throw new TypeError("Network error");
        }
        return makeResponse({ sessions: [] });
      },
    });
    await expect(client.createSession({ prompt: "Research", agentId: "codex" })).rejects.toThrow(
      "Network error",
    );
    expect(writes).toBe(1);
    expect(client.connectionError.value).not.toBeNull();
    await client.listSessions();
    expect(established).toBe(2);
    expect(client.connectionError.value).toBeNull();
  });

  it("reports proxy upstream failures as offline, never replays writes, and recovers on retry", async () => {
    let offline = false;
    let sessionRequests = 0;
    let writes = 0;
    const client = createBridgeClient({
      fetchImpl: async (input, init) => {
        if (String(input) === "/auth/session") {
          sessionRequests++;
          return new Response(null, { status: offline ? 500 : 204 });
        }
        if (init?.method === "POST") writes++;
        if (offline)
          return new Response(null, {
            status: 502,
            headers: { "X-Anchor-Connection": "upstream-unavailable" },
          });
        if (init?.method === "POST") return makeResponse({ error: "Business failure" }, 500);
        return makeResponse({ sessions: [] });
      },
    });
    await client.listSessions();
    offline = true;
    await expect(
      client.createSession({ prompt: "Research", agentId: "codex" }),
    ).rejects.toMatchObject({ status: 502 });
    expect(writes).toBe(1);
    expect(sessionRequests).toBe(1);
    expect(client.connectionError.value).toContain("确认 Anchor 正在运行");
    await expect(client.listSessions()).rejects.toMatchObject({ status: 500 });
    expect(client.connectionError.value).toContain("确认 Anchor 正在运行");
    expect(sessionRequests).toBe(2);
    offline = false;
    await client.listSessions();
    expect(sessionRequests).toBe(3);
    expect(client.connectionError.value).toBeNull();
    await expect(
      client.createSession({ prompt: "Research", agentId: "codex" }),
    ).rejects.toMatchObject({ status: 500 });
    expect(writes).toBe(2);
    expect(client.connectionError.value).toBeNull();
    expect(client.apiError.value).toBe("Business failure");
  });

  it("TC-P2-WEB-01: loads 16 skills, manages multi-turn createTurn (auto/plan + skillId), specialist.status FSM, turnId grouping, and terminal refresh", async () => {
    const groups: readonly SkillGroup[] = ["Companies", "Valuation", "Markets", "Risk"];
    const mockSkills: SkillSummary[] = Array.from({ length: 16 }, (_, idx) => ({
      id: `skill-${idx + 1}`,
      name: `Skill ${idx + 1}`,
      group: groups[idx % 4] ?? "Companies",
      description: `Financial research skill #${idx + 1}`,
      recommendedTools: ["yahoo_quote", "quant_dcf"],
    }));

    const baseSession: ResearchSession = {
      id: "sess_p2_1",
      title: "NVDA Multi-Turn Research",
      ticker: "NVDA",
      status: "RUNNING",
      preferredAgent: "agy",
      createdAt: "2026-12-19T11:00:00Z",
      updatedAt: "2026-12-19T11:00:00Z",
    };

    const turn1: SessionTurn = {
      id: "turn_1",
      sessionId: "sess_p2_1",
      turnIndex: 1,
      prompt: "Draft a research plan for NVDA",
      mode: "plan",
      agentId: "agy",
      skillId: "company-snapshot",
      status: "COMPLETED",
      report: null,
      createdAt: "2026-12-19T11:00:00Z",
      completedAt: "2026-12-19T11:01:00Z",
    };

    const turn2Running: SessionTurn = {
      id: "turn_2",
      sessionId: "sess_p2_1",
      turnIndex: 2,
      prompt: "Execute plan with DCF valuation",
      mode: "auto",
      agentId: "agy",
      skillId: "dcf-valuation",
      status: "RUNNING",
      report: null,
      createdAt: "2026-12-19T11:02:00Z",
      completedAt: null,
    };

    const turn2Bundle: ReportBundle = {
      schemaVersion: 1,
      sessionId: "sess_p2_1",
      title: "NVDA DCF Valuation",
      markdown: "Valuation supported by [ev_22223333].",
      frozenEvidence: [
        {
          evidenceId: "ev_22223333",
          sessionId: "sess_p2_1",
          kind: "agent_report",
          source: "specialist:quant",
          title: "Quant Specialist Report",
          asOf: "2026-12-19T11:03:00Z",
          summary: "Monte Carlo & DCF sensitivity complete",
          rawPayload: { fairValue: 145 },
          contentHash: "hash_quant",
          createdAt: "2026-12-19T11:03:00Z",
        },
      ],
      audit: {
        validCitations: ["ev_22223333"],
        missingCitations: [],
        unusedEvidenceIds: [],
      },
      generatedAt: "2026-12-19T11:04:00Z",
    };

    const turn2Completed: SessionTurn = {
      ...turn2Running,
      status: "COMPLETED",
      report: turn2Bundle,
      completedAt: "2026-12-19T11:04:00Z",
    };

    let detailRefreshCount = 0;
    const turnPayloads: unknown[] = [];
    const sessionPayloads: unknown[] = [];

    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/auth/session") return new Response(null, { status: 204 });
      expect(init?.credentials).toBe("same-origin");

      if (url === "/api/skills" && init?.method === "GET") {
        return makeResponse({ skills: mockSkills });
      }
      if (url === "/api/sessions" && init?.method === "POST") {
        sessionPayloads.push(JSON.parse(String(init.body)));
        return makeResponse({ session: baseSession }, 201);
      }
      if (url === "/api/sessions/sess_p2_1/turns" && init?.method === "POST") {
        turnPayloads.push(JSON.parse(String(init.body)));
        return makeResponse(
          {
            session: { ...baseSession, status: "RUNNING" },
            turn: turn2Running,
          },
          201,
        );
      }
      if (url === "/api/sessions/sess_p2_1" && init?.method === "GET") {
        detailRefreshCount += 1;
        if (detailRefreshCount === 1) {
          return makeResponse({
            session: { ...baseSession, status: "IDLE" },
            turns: [turn1],
            report: null,
            evidence: [],
            events: [
              {
                seq: 1,
                sessionId: "sess_p2_1",
                turnId: "turn_1",
                timestamp: "2026-12-19T11:00:10Z",
                schemaVersion: WORKBENCH_SCHEMA_VERSION,
                type: "agent.delta",
                stream: "message",
                text: "Plan outline ready.",
              },
            ],
          });
        }
        return makeResponse({
          session: { ...baseSession, status: "COMPLETED" },
          turns: [turn1, turn2Completed],
          report: turn2Bundle,
          evidence: turn2Bundle.frozenEvidence,
        });
      }
      return makeResponse({ message: "Not found" }, 404);
    });

    const client = createBridgeClient({
      fetchImpl,
      WebSocketImpl: MockWebSocket as unknown as WebSocketConstructor,
    });

    // 1. Load 16 skills
    const loadedSkills = await client.fetchSkills();
    expect(loadedSkills).toHaveLength(16);
    expect(client.skills.value).toHaveLength(16);
    expect(client.skills.value[15]?.id).toBe("skill-16");

    // 2. Create session with plan mode
    const created = await client.createSession({
      ticker: "NVDA",
      prompt: "Draft a research plan for NVDA",
      agentId: "agy",
      skillId: "company-snapshot",
      mode: "plan",
    });
    expect(created.id).toBe("sess_p2_1");
    expect(sessionPayloads[0]).toMatchObject({ mode: "plan", skillId: "company-snapshot" });

    // Load initial session detail (Turn 1 completed)
    await client.getSession("sess_p2_1");
    expect(client.turns.value).toHaveLength(1);
    expect(client.eventsByTurn.value.turn_1).toHaveLength(1);
    expect(client.turnStreams.value.turn_1?.rawTrace).toBe("Plan outline ready.");

    // 3. Create Turn 2 in auto mode with skillId -> auto-connects WebSocket
    const turnResp = await client.createTurn("sess_p2_1", {
      prompt: "Execute plan with DCF valuation",
      mode: "auto",
      skillId: "dcf-valuation",
    });
    expect(turnResp.turn.id).toBe("turn_2");
    expect(turnPayloads[0]).toEqual({
      prompt: "Execute plan with DCF valuation",
      mode: "auto",
      skillId: "dcf-valuation",
    });
    expect(client.turns.value.map((t) => t.id)).toEqual(["turn_1", "turn_2"]);
    expect(MockWebSocket.instances).toHaveLength(1);

    const socket = MockWebSocket.instances[0];
    socket?.triggerOpen();
    expect(JSON.parse(socket?.sentFrames[0] ?? "{}")).toEqual({
      type: "subscribe",
      sessionId: "sess_p2_1",
      lastSeq: 1,
    });

    // 4. Specialist FSM: queued -> running -> completed (with evidenceId) + failed specialist
    socket?.triggerEvent({
      seq: 2,
      sessionId: "sess_p2_1",
      turnId: "turn_2",
      timestamp: "2026-12-19T11:02:10Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "specialist.status",
      subRunId: "sub_quant_1",
      agent: "quant",
      label: "量化与技术研究",
      brief: "Compute DCF sensitivity and volatility",
      status: "queued",
    });
    expect(client.specialistRuns.value).toHaveLength(1);
    expect(client.specialistRuns.value[0]?.status).toBe("queued");

    socket?.triggerEvent({
      seq: 3,
      sessionId: "sess_p2_1",
      turnId: "turn_2",
      timestamp: "2026-12-19T11:02:15Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "specialist.status",
      subRunId: "sub_quant_1",
      agent: "quant",
      label: "量化与技术研究",
      brief: "Running DCF & Monte Carlo",
      status: "running",
    });
    expect(client.specialistRuns.value).toHaveLength(1);
    expect(client.specialistRuns.value[0]?.status).toBe("running");

    socket?.triggerEvent({
      seq: 4,
      sessionId: "sess_p2_1",
      turnId: "turn_2",
      timestamp: "2026-12-19T11:03:00Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "specialist.status",
      subRunId: "sub_quant_1",
      agent: "quant",
      label: "量化与技术研究",
      brief: "DCF sensitivity complete",
      status: "completed",
      evidenceId: "ev_22223333",
      durationMs: 45_000,
    });
    socket?.triggerEvent({
      seq: 5,
      sessionId: "sess_p2_1",
      turnId: "turn_2",
      timestamp: "2026-12-19T11:03:05Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "specialist.status",
      subRunId: "sub_risk_1",
      agent: "risk",
      label: "风险评估",
      brief: "Assess tail risk",
      status: "failed",
      error: "Specialist timed out",
    });

    expect(client.specialistRuns.value).toHaveLength(2);
    expect(client.specialistRuns.value[0]).toMatchObject({
      subRunId: "sub_quant_1",
      agent: "quant",
      status: "completed",
      evidenceId: "ev_22223333",
      durationMs: 45_000,
      turnId: "turn_2",
      updatedAt: "2026-12-19T11:03:00Z",
    });
    expect(client.specialistRuns.value[1]).toMatchObject({
      subRunId: "sub_risk_1",
      status: "failed",
      error: "Specialist timed out",
    });

    // 5. Turn-scoped tool calls & streams
    socket?.triggerEvent({
      seq: 6,
      sessionId: "sess_p2_1",
      turnId: "turn_2",
      timestamp: "2026-12-19T11:03:10Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "tool.called",
      toolName: "quant_dcf",
      callId: "call_dcf",
      status: "succeeded",
      evidenceId: "ev_22223333",
    });
    socket?.triggerEvent({
      seq: 7,
      sessionId: "sess_p2_1",
      turnId: "turn_2",
      timestamp: "2026-12-19T11:03:20Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "agent.delta",
      stream: "thought",
      text: "Synthesizing DCF result.",
    });
    socket?.triggerEvent({
      seq: 8,
      sessionId: "sess_p2_1",
      turnId: "turn_2",
      timestamp: "2026-12-19T11:03:25Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "agent.delta",
      stream: "message",
      text: "Fair value is $145.",
    });

    expect(client.eventsByTurn.value.turn_1).toHaveLength(1);
    expect(client.eventsByTurn.value.turn_2).toHaveLength(7);
    expect(client.turnStreams.value.turn_2?.thoughtTrace).toBe("Synthesizing DCF result.");
    expect(client.turnStreams.value.turn_2?.rawTrace).toBe("Fair value is $145.");
    expect(client.turnStreams.value.turn_2?.toolCalls).toHaveLength(1);
    expect(client.turnStreams.value.turn_2?.specialistRuns).toHaveLength(2);

    // 6. Terminal run.completed event triggers background session refresh & updates turn_2
    socket?.triggerEvent({
      seq: 9,
      sessionId: "sess_p2_1",
      turnId: "turn_2",
      timestamp: "2026-12-19T11:04:00Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "run.completed",
      bundle: turn2Bundle,
    });

    // Flush microtasks for background refresh
    await vi.waitFor(() => {
      expect(detailRefreshCount).toBe(2);
    });

    expect(client.sessionStatus.value).toBe("COMPLETED");
    expect(client.turns.value[1]?.status).toBe("COMPLETED");
    expect(client.turns.value[1]?.report?.title).toBe("NVDA DCF Valuation");
    expect(client.evidence.value.some((e) => e.evidenceId === "ev_22223333")).toBe(true);
  });

  it("TC-P2-WEB-01: safely groups legacy events without turnId and clears specialistRuns/turns on cross-session switch", async () => {
    const sessionA: ResearchSession = {
      id: "sess_a",
      title: "Session A",
      ticker: "AAPL",
      status: "COMPLETED",
      preferredAgent: "agy",
      createdAt: "2026-12-19T10:00:00Z",
      updatedAt: "2026-12-19T10:05:00Z",
    };
    const sessionB: ResearchSession = {
      id: "sess_b",
      title: "Session B",
      ticker: "MSFT",
      status: "IDLE",
      preferredAgent: "codex",
      createdAt: "2026-12-19T12:00:00Z",
      updatedAt: "2026-12-19T12:00:00Z",
    };

    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/auth/session") return new Response(null, { status: 204 });
      if (url === "/api/skills") {
        return makeResponse({
          skills: [
            {
              id: "full-analysis",
              name: "Full Analysis",
              group: "Companies",
              description: "Complete analysis",
              recommendedTools: ["yahoo_quote"],
            },
          ],
        });
      }
      if (url === "/api/sessions/sess_b") {
        return makeResponse({
          session: sessionB,
          turns: [],
          report: null,
          evidence: [],
        });
      }
      if (url === "/api/sessions/sess_a") {
        return makeResponse({
          session: sessionA,
          turns: [
            {
              id: "turn_a1",
              sessionId: "sess_a",
              turnIndex: 1,
              prompt: "Analyze AAPL",
              mode: "auto",
              agentId: "agy",
              skillId: null,
              status: "COMPLETED",
              report: null,
              createdAt: "2026-12-19T10:00:00Z",
              completedAt: "2026-12-19T10:05:00Z",
            },
          ],
          report: null,
          evidence: [],
        });
      }
      return makeResponse({ message: "Not found" }, 404);
    });

    const client = createBridgeClient({
      fetchImpl,
      WebSocketImpl: MockWebSocket as unknown as WebSocketConstructor,
    });

    await client.fetchSkills();
    expect(client.skills.value).toHaveLength(1);

    // Phase 1 legacy events without turnId when turns[] is empty -> grouped under LEGACY_TURN_KEY
    await client.connect("sess_legacy");
    const legacySocket = MockWebSocket.instances[0];
    legacySocket?.triggerOpen();
    legacySocket?.triggerEvent({
      seq: 1,
      sessionId: "sess_legacy",
      timestamp: "2026-12-19T09:00:00Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "agent.delta",
      stream: "message",
      text: "Phase 1 legacy output.",
    });

    expect(client.eventsByTurn.value[LEGACY_TURN_KEY]).toHaveLength(1);
    expect(client.turnStreams.value[LEGACY_TURN_KEY]?.rawTrace).toBe("Phase 1 legacy output.");

    // Switch to sess_a with turns and specialistRuns
    await client.getSession("sess_a");
    expect(client.turns.value).toHaveLength(1);
    expect(client.eventsByTurn.value[LEGACY_TURN_KEY]).toBeUndefined();

    client.ingestEvents([
      {
        seq: 1,
        sessionId: "sess_a",
        timestamp: "2026-12-19T10:01:00Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "specialist.status",
        subRunId: "sub_a1",
        agent: "equity",
        label: "权益基本面研究",
        brief: "Review AAPL 10-K",
        status: "running",
      },
    ]);
    expect(client.specialistRuns.value).toHaveLength(1);
    // Legacy event without turnId while turns=[turn_a1] falls back to latest turn (turn_a1)
    expect(client.eventsByTurn.value.turn_a1).toHaveLength(1);
    expect(client.turnStreams.value.turn_a1?.specialistRuns).toHaveLength(1);

    const attempt = {
      sessionId: "sess_a",
      turnId: "turn_a1",
      timestamp: "2026-12-19T10:02:00Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
    } as const;
    client.ingestEvents([{ ...attempt, seq: 3, type: "session.state", status: "RUNNING" }]);
    // Out-of-order old confirmation causes replay, but the retry is still unconfirmed.
    client.ingestEvents([{ ...attempt, seq: 2, type: "config.confirmed", modelId: "old" }]);
    expect(client.turns.value[0]?.actualConfig).toBeUndefined();
    client.ingestEvents([{ ...attempt, seq: 4, type: "config.confirmed", modelId: "new" }]);
    expect(client.turns.value[0]?.actualConfig?.modelId).toBe("new");

    // Switch to sess_b -> must wipe specialistRuns and turns from sess_a, but preserve global skills
    await client.getSession("sess_b");
    expect(client.activeSession.value?.id).toBe("sess_b");
    expect(client.turns.value).toHaveLength(0);
    expect(client.specialistRuns.value).toHaveLength(0);
    expect(client.events.value).toHaveLength(0);
    expect(client.skills.value).toHaveLength(1);
  });

  it("TC-P2-WEB-01: reconnects WebSocket when createTurn switches to a different session while an older socket is open", async () => {
    const sessionA: ResearchSession = {
      id: "sess_old",
      title: "Old Session",
      ticker: "AAPL",
      status: "RUNNING",
      preferredAgent: "agy",
      createdAt: "2026-12-19T10:00:00Z",
      updatedAt: "2026-12-19T10:00:00Z",
    };
    const sessionB: ResearchSession = {
      id: "sess_new",
      title: "New Session",
      ticker: "NVDA",
      status: "RUNNING",
      preferredAgent: "agy",
      createdAt: "2026-12-19T11:00:00Z",
      updatedAt: "2026-12-19T11:00:00Z",
    };
    const turnB: SessionTurn = {
      id: "turn_b1",
      sessionId: "sess_new",
      turnIndex: 1,
      prompt: "Analyze NVDA",
      mode: "auto",
      agentId: "agy",
      skillId: null,
      status: "RUNNING",
      report: null,
      createdAt: "2026-12-19T11:00:00Z",
      completedAt: null,
    };

    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/auth/session") return new Response(null, { status: 204 });
      if (url === "/api/sessions/sess_new/turns" && init?.method === "POST") {
        return makeResponse({ session: sessionB, turn: turnB }, 201);
      }
      return makeResponse({ message: "Not found" }, 404);
    });

    const client = createBridgeClient({
      fetchImpl,
      WebSocketImpl: MockWebSocket as unknown as WebSocketConstructor,
    });

    // Connect actively to sessionA first
    await client.connect(sessionA.id);
    expect(MockWebSocket.instances).toHaveLength(1);
    const oldSocket = MockWebSocket.instances[0];
    oldSocket?.triggerOpen();
    expect(client.wsStatus.value).toBe("connected");

    // Ingest specialist event on sessionA
    oldSocket?.triggerEvent({
      seq: 1,
      sessionId: sessionA.id,
      timestamp: "2026-12-19T10:00:05Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "specialist.status",
      subRunId: "sub_old",
      agent: "macro",
      label: "宏观策略研究",
      brief: "Macro check",
      status: "running",
    });
    expect(client.specialistRuns.value).toHaveLength(1);

    // Call createTurn on sessionB while sessionA's socket is still active
    await client.createTurn(sessionB.id, { prompt: "Analyze NVDA", mode: "auto" });

    expect(oldSocket?.closed).toBe(true);
    expect(MockWebSocket.instances).toHaveLength(2);
    const newSocket = MockWebSocket.instances[1];
    expect(client.activeSession.value?.id).toBe("sess_new");
    expect(client.specialistRuns.value).toHaveLength(0);
    expect(client.turns.value.map((t) => t.id)).toEqual(["turn_b1"]);

    newSocket?.triggerOpen();
    expect(JSON.parse(newSocket?.sentFrames[0] ?? "{}")).toEqual({
      type: "subscribe",
      sessionId: "sess_new",
      lastSeq: 0,
    });
  });

  it("TC-P2-WEB-01: avoids redundant background refresh on replayed terminal events and aborts in-flight refresh on session switch", async () => {
    const sessionA: ResearchSession = {
      id: "sess_refresh_a",
      title: "Refresh A",
      ticker: "AAPL",
      status: "RUNNING",
      preferredAgent: "agy",
      createdAt: "2026-12-19T10:00:00Z",
      updatedAt: "2026-12-19T10:00:00Z",
    };
    const sessionB: ResearchSession = {
      id: "sess_refresh_b",
      title: "Refresh B",
      ticker: "MSFT",
      status: "IDLE",
      preferredAgent: "codex",
      createdAt: "2026-12-19T11:00:00Z",
      updatedAt: "2026-12-19T11:00:00Z",
    };

    let getACount = 0;
    let firstASignal: AbortSignal | undefined;
    let resolveFirstA: ((res: Response) => void) | undefined;

    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/auth/session") return new Response(null, { status: 204 });
      if (url === "/api/sessions/sess_refresh_a") {
        getACount += 1;
        if (getACount === 1) {
          return makeResponse({ session: sessionA, turns: [], report: null, evidence: [] });
        }
        // Hold second GET /api/sessions/sess_refresh_a (background refresh) pending so we can observe abort
        firstASignal = init?.signal as AbortSignal | undefined;
        return await new Promise<Response>((resolve) => {
          resolveFirstA = resolve;
        });
      }
      if (url === "/api/sessions/sess_refresh_b") {
        return makeResponse({ session: sessionB, turns: [], report: null, evidence: [] });
      }
      return makeResponse({ message: "Not found" }, 404);
    });

    const client = createBridgeClient({
      fetchImpl,
      WebSocketImpl: MockWebSocket as unknown as WebSocketConstructor,
    });

    await client.getSession(sessionA.id);
    await client.connect(sessionA.id);
    const socket = MockWebSocket.instances[0];
    socket?.triggerOpen();

    const completedEvent: WorkbenchEvent = {
      seq: 1,
      sessionId: sessionA.id,
      timestamp: "2026-12-19T10:02:00Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "run.completed",
    };

    // Trigger terminal event once -> initiates background refresh #1 (getACount === 2)
    socket?.triggerEvent(completedEvent);
    await Promise.resolve();
    expect(getACount).toBe(2);
    expect(firstASignal?.aborted).toBe(false);

    // Replaying duplicate seq=1 must NOT trigger another GET /api/sessions/sess_refresh_a
    socket?.triggerEvent(completedEvent);
    await Promise.resolve();
    expect(getACount).toBe(2);

    // Switching to sessionB must abort the in-flight background refresh for sessionA
    await client.getSession(sessionB.id);
    expect(firstASignal?.aborted).toBe(true);
    expect(client.activeSession.value?.id).toBe(sessionB.id);

    // Even if the stale promise resolves late with sessionA data, sessionB state remains untouched
    resolveFirstA?.(
      makeResponse({
        session: { ...sessionA, status: "COMPLETED" },
        turns: [
          {
            id: "stale_turn_a",
            sessionId: sessionA.id,
            turnIndex: 1,
            prompt: "Stale",
            mode: "auto",
            agentId: "agy",
            skillId: null,
            status: "COMPLETED",
            report: null,
            createdAt: "2026-12-19T10:00:00Z",
            completedAt: "2026-12-19T10:02:00Z",
          },
        ],
        report: null,
        evidence: [],
      }),
    );
    await Promise.resolve();
    await Promise.resolve();

    expect(client.activeSession.value?.id).toBe(sessionB.id);
    expect(client.turns.value).toHaveLength(0);
  });
});

it("market reads use authenticated requests, validate responses, and preserve research error state", async () => {
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/auth/session")) return new Response(null, { status: 204 });
    expect(init?.credentials).toBe("same-origin");
    if (url.includes("/market/search")) return makeResponse({ results: [{ symbol: "AAPL" }] });
    if (url.endsWith("symbol=AAPL")) return makeResponse({ symbol: "AAPL", quote: null });
    if (url.endsWith("symbol=NVDA")) return makeResponse({ symbol: "MSFT", quote: null });
    if (url.endsWith("symbol=TSLA"))
      return makeResponse({ symbol: "TSLA", quote: { symbol: "TSLA", price: "bad" } });
    return makeResponse({ error: "upstream failure" }, 502);
  });
  const client = createBridgeClient({ fetchImpl });
  client.apiError.value = "research error";
  const controller = new AbortController();
  expect(await client.searchMarket("Apple Inc.", controller.signal)).toEqual({
    results: [{ symbol: "AAPL" }],
  });
  expect(fetchImpl).toHaveBeenCalledWith(
    "/api/market/search?q=Apple%20Inc.",
    expect.objectContaining({ signal: controller.signal }),
  );
  expect(await client.getMarketQuote(" aapl ")).toEqual({ symbol: "AAPL", quote: null });
  await expect(client.getMarketQuote("MSFT")).rejects.toBeInstanceOf(BridgeApiError);
  await expect(client.getMarketQuote("NVDA")).rejects.toThrow("行情标的与查询不一致");
  await expect(client.getMarketQuote("TSLA")).rejects.toThrow();
  expect(client.apiError.value).toBe("research error");
  expect(client.isLoading.value).toBe(false);
});

function navigationSession(id: string): ResearchSession {
  return {
    id,
    title: id,
    ticker: "AAPL",
    status: "COMPLETED",
    preferredAgent: "agy",
    createdAt: "2026-12-19T10:00:00Z",
    updatedAt: "2026-12-19T10:00:00Z",
  };
}
function navigationDetail(id: string) {
  return { session: navigationSession(id), turns: [], report: null, evidence: [], events: [] };
}

describe("latest navigation wins", () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
  });

  it("invalidates history at submission intent while preserving the current running subscription", async () => {
    const pending = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    let signal: AbortSignal | null | undefined;
    const client = createBridgeClient({
      WebSocketImpl: MockWebSocket,
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url === "/auth/session") return new Response(null, { status: 204 });
        if (url.endsWith("/old")) {
          signal = init?.signal;
          started.resolve();
          return pending.promise;
        }
        return makeResponse({
          ...navigationDetail("running"),
          session: { ...navigationSession("running"), status: "RUNNING" },
        });
      },
    });
    await client.loadSession("running");
    const socket = MockWebSocket.instances[0];
    socket?.triggerOpen();
    const stale = client.loadSession("old");
    await started.promise;
    client.invalidateNavigation(); // Before the asynchronous preference save finishes.
    expect(signal?.aborted).toBe(true);
    pending.resolve(makeResponse(navigationDetail("old")));
    expect(await stale).toBeNull();
    expect(socket?.closed).toBe(false);
    expect(client.activeSession.value?.id).toBe("running");
    socket?.triggerEvent({
      seq: 1,
      sessionId: "running",
      timestamp: "2026-12-19T10:00:01Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "agent.delta",
      stream: "message",
      text: "still receiving",
    });
    expect(client.rawTrace.value).toContain("still receiving");
    expect(client.wsStatus.value).toBe("connected");
    client.disconnect();
  });

  it("keeps the original socket subscribed while a target loads and after failure", async () => {
    const pending = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    const client = createBridgeClient({
      WebSocketImpl: MockWebSocket,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url === "/auth/session") return new Response(null, { status: 204 });
        if (url.endsWith("/missing")) {
          started.resolve();
          return pending.promise;
        }
        if (url.endsWith("/next")) return makeResponse(navigationDetail("next"));
        return makeResponse({
          ...navigationDetail("running"),
          session: { ...navigationSession("running"), status: "RUNNING" },
        });
      },
    });
    await client.loadSession("running");
    const socket = MockWebSocket.instances[0];
    socket?.triggerOpen();
    const loadFailed = client.loadSession("missing");
    const rejection = expect(loadFailed).rejects.toMatchObject({ status: 404 });
    await started.promise;
    expect(socket?.closed).toBe(false);
    socket?.triggerEvent({
      seq: 1,
      sessionId: "running",
      timestamp: "2026-12-19T10:00:01Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "agent.delta",
      stream: "message",
      text: "while loading",
    });
    pending.resolve(makeResponse({ error: "missing" }, 404));
    await rejection;
    socket?.triggerEvent({
      seq: 2,
      sessionId: "running",
      timestamp: "2026-12-19T10:00:02Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "agent.delta",
      stream: "message",
      text: "after failure",
    });
    expect(client.lastSeq.value).toBe(2);
    expect(client.rawTrace.value).toContain("while loading");
    expect(client.rawTrace.value).toContain("after failure");
    expect(client.activeSession.value?.id).toBe("running");
    expect(client.wsStatus.value).toBe("connected");
    expect(socket?.closed).toBe(false);
    await client.loadSession("next");
    expect(socket?.closed).toBe(true);
    expect(client.activeSession.value?.id).toBe("next");
    expect(MockWebSocket.instances).toHaveLength(2);
    client.disconnect();
  });

  it.each(["switch", "home", "new"])(
    "discards delayed foreground history after %s",
    async (action) => {
      const pending = Promise.withResolvers<Response>();
      const started = Promise.withResolvers<void>();
      let signal: AbortSignal | null | undefined;
      const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/auth/session") return new Response(null, { status: 204 });
        if (url === "/api/sessions/old") {
          signal = init?.signal;
          started.resolve();
          return pending.promise;
        }
        if (url === "/api/sessions/new") return makeResponse(navigationDetail("new"));
        if (url === "/api/sessions" && init?.method === "POST")
          return makeResponse({ session: navigationSession("created") }, 201);
        throw new Error("Unexpected navigation request");
      });
      const client = createBridgeClient({ fetchImpl, WebSocketImpl: MockWebSocket });
      const old = client.loadSession("old");
      await started.promise;
      if (action === "switch") await client.loadSession("new");
      else if (action === "home") client.clearCurrentSession();
      else await client.createSession({ prompt: "New research", agentId: "agy" });
      expect(signal?.aborted).toBe(true);
      // Late completion deliberately ignores AbortSignal, exercising the generation check.
      pending.resolve(makeResponse(navigationDetail("old")));
      expect(await old).toBeNull();
      expect(client.activeSession.value?.id ?? null).toBe(
        action === "switch" ? "new" : action === "home" ? null : "created",
      );
      expect(client.apiError.value).toBeNull();
      expect(MockWebSocket.instances).toHaveLength(action === "switch" ? 1 : 0);
      client.disconnect();
    },
  );

  it("discards a late create response and keeps its persisted session available in history", async () => {
    const pending = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    const client = createBridgeClient({
      WebSocketImpl: MockWebSocket,
      fetchImpl: async (input, init) => {
        if (String(input) === "/auth/session") return new Response(null, { status: 204 });
        if (init?.method === "POST") {
          started.resolve();
          return pending.promise;
        }
        return makeResponse(navigationDetail("latest"));
      },
    });
    const created = client.createSession({ prompt: "New research", agentId: "agy" });
    await started.promise;
    await client.loadSession("latest");
    pending.resolve(makeResponse({ session: navigationSession("created") }, 201));
    expect((await created).id).toBe("created");
    expect(client.activeSession.value?.id).toBe("latest");
    expect(client.sessions.value.map((item) => item.id)).toContain("created");
    expect(MockWebSocket.instances).toHaveLength(1);
    client.disconnect();
  });

  it("ignores stale history errors, allows read-only background history and surfaces the latest failure", async () => {
    const pending = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    const client = createBridgeClient({
      WebSocketImpl: MockWebSocket,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url === "/auth/session") return new Response(null, { status: 204 });
        if (url.endsWith("/old")) {
          started.resolve();
          return pending.promise;
        }
        if (url.endsWith("/missing")) return makeResponse({ error: "missing" }, 404);
        return makeResponse(navigationDetail(url.endsWith("/latest") ? "latest" : "frozen"));
      },
    });
    const old = client.loadSession("old");
    await started.promise;
    await client.loadSession("latest");
    pending.resolve(makeResponse({ error: "stale error" }, 500));
    expect(await old).toBeNull();
    expect(client.apiError.value).toBeNull();
    expect((await client.readSessionDetail("frozen")).session.id).toBe("frozen");
    expect(client.activeSession.value?.id).toBe("latest");
    expect(MockWebSocket.instances).toHaveLength(1);
    await expect(client.loadSession("missing")).rejects.toMatchObject({ status: 404 });
    expect(client.apiError.value).toBe("missing");
    client.disconnect();
  });

  it("TC-WEB-01: handles question.asked, AWAITING_CLARIFICATION state, and question.answered events", async () => {
    const sessionId = "sess_clarify_1";
    const turnId = "turn_clarify_1";
    const clarificationSet: ClarificationSet = {
      turnId,
      sessionId,
      questions: [
        {
          id: "horizon",
          prompt: "请选择关注周期",
          options: [
            { id: "short", label: "3-6 个月", custom: false },
            { id: "long", label: "3-5 年", custom: false },
          ],
          allowCustom: false,
        },
        {
          id: "focus",
          prompt: "最关注的核心维度？",
          options: [
            { id: "valuation", label: "估值倍数", custom: false },
            { id: "other", label: "自定义", custom: true },
          ],
          allowCustom: true,
        },
      ],
      createdAt: "2026-12-24T10:00:00.000Z",
      expiresAt: "2026-12-24T10:30:00.000Z",
    };

    const client = createBridgeClient({
      fetchImpl: vi.fn(async () => new Response(null, { status: 204 })),
      WebSocketImpl: MockWebSocket as unknown as WebSocketConstructor,
    });
    await client.connect(sessionId);
    const socket = MockWebSocket.instances[0];
    socket?.triggerOpen();

    client.turns.value = [
      {
        id: turnId,
        sessionId,
        turnIndex: 1,
        prompt: "帮我研究半导体行业",
        mode: "auto",
        agentId: "codex",
        skillId: null,
        status: "RUNNING",
        report: null,
        createdAt: "2026-12-24T10:00:00.000Z",
        completedAt: null,
      },
    ];

    socket?.triggerEvent({
      seq: 1,
      sessionId,
      turnId,
      timestamp: "2026-12-24T10:00:05.000Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "question.asked",
      payload: clarificationSet,
    });
    socket?.triggerEvent({
      seq: 2,
      sessionId,
      turnId,
      timestamp: "2026-12-24T10:00:06.000Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "session.state",
      status: "AWAITING_CLARIFICATION",
    });

    expect(client.sessionStatus.value).toBe("AWAITING_CLARIFICATION");
    expect(client.turns.value[0]?.status).toBe("AWAITING_CLARIFICATION");
    expect(client.turns.value[0]?.completedAt).toBeNull();
    expect(client.pendingClarification.value).toEqual(clarificationSet);
    expect(client.turnStreams.value[turnId]?.clarification).toEqual({
      set: clarificationSet,
      answers: [],
      status: "pending",
    });

    socket?.triggerEvent({
      seq: 3,
      sessionId,
      turnId,
      timestamp: "2026-12-24T10:01:00.000Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "question.answered",
      payload: {
        answerToTurnId: turnId,
        questionId: "horizon",
        optionId: "long",
      },
    });
    socket?.triggerEvent({
      seq: 4,
      sessionId,
      turnId,
      timestamp: "2026-12-24T10:01:01.000Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "question.answered",
      payload: {
        answerToTurnId: turnId,
        questionId: "focus",
        optionId: "other",
        customText: "现金流质量",
      },
    });

    expect(client.pendingClarification.value).toBeNull();
    expect(client.turnStreams.value[turnId]?.clarification?.status).toBe("answered");
    expect(client.turnStreams.value[turnId]?.clarification?.answers).toHaveLength(2);
    expect(client.turnStreams.value[turnId]?.clarification?.answers[1]?.customText).toBe(
      "现金流质量",
    );
    client.disconnect();
  });

  it("TC-WEB-02 & TC-WEB-03: restores pendingClarification via loadSession and submits clarification with state sync", async () => {
    const sessionId = "sess_clarify_2";
    const turnId = "turn_clarify_2";
    const pendingSet: ClarificationSet = {
      turnId,
      sessionId,
      questions: [
        {
          id: "ticker",
          prompt: "确认研究标的",
          options: [
            { id: "nvda", label: "NVDA", custom: false },
            { id: "amd", label: "AMD", custom: false },
          ],
          allowCustom: false,
        },
      ],
      createdAt: "2026-12-24T10:00:00.000Z",
      expiresAt: "2026-12-24T10:30:00.000Z",
    };
    const awaitingSession: ResearchSession = {
      id: sessionId,
      title: "AI 芯片研究",
      ticker: null,
      status: "AWAITING_CLARIFICATION",
      preferredAgent: "codex",
      createdAt: "2026-12-24T10:00:00.000Z",
      updatedAt: "2026-12-24T10:00:05.000Z",
    };
    const awaitingTurn: SessionTurn = {
      id: turnId,
      sessionId,
      turnIndex: 1,
      prompt: "研究 AI 芯片龙头",
      mode: "auto",
      agentId: "codex",
      skillId: null,
      status: "AWAITING_CLARIFICATION",
      report: null,
      createdAt: "2026-12-24T10:00:00.000Z",
      completedAt: null,
    };

    const submittedBodies: unknown[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/auth/session") return new Response(null, { status: 204 });
      if (url === `/api/sessions/${sessionId}` && init?.method === "GET") {
        return makeResponse({
          session: awaitingSession,
          turns: [awaitingTurn],
          report: null,
          evidence: [],
          events: [],
          pendingClarification: pendingSet,
        });
      }
      if (
        url === `/api/sessions/${sessionId}/clarifications/${turnId}/answer` &&
        init?.method === "POST"
      ) {
        submittedBodies.push(JSON.parse(String(init.body)));
        return makeResponse({
          set: pendingSet,
          answer: {
            answerToTurnId: turnId,
            questionId: "ticker",
            optionId: "nvda",
          },
          resumed: true,
          session: { ...awaitingSession, status: "RUNNING" },
          turn: { ...awaitingTurn, status: "RUNNING" },
        });
      }
      return makeResponse({ message: "Not found" }, 404);
    });

    const client = createBridgeClient({
      fetchImpl,
      WebSocketImpl: MockWebSocket as unknown as WebSocketConstructor,
    });

    // TC-WEB-02: loadSession restores pendingClarification
    const detail = await client.loadSession(sessionId);
    expect(detail?.pendingClarification).toEqual(pendingSet);
    expect(client.pendingClarification.value).toEqual(pendingSet);
    expect(client.sessionStatus.value).toBe("AWAITING_CLARIFICATION");

    // TC-WEB-03: submitClarification posts answer and syncs session/turn
    const resp = await client.submitClarification(sessionId, turnId, {
      answerToTurnId: turnId,
      questionId: "ticker",
      optionId: "nvda",
    });

    expect(submittedBodies).toEqual([
      {
        answerToTurnId: turnId,
        questionId: "ticker",
        optionId: "nvda",
      },
    ]);
    expect(resp.resumed).toBe(true);
    expect(client.pendingClarification.value).toBeNull();
    expect(client.sessionStatus.value).toBe("RUNNING");
    expect(client.turns.value[0]?.status).toBe("RUNNING");
    expect(client.turnStreams.value[turnId]?.clarification?.status).toBe("answered");
    client.disconnect();
  });
});

describe("thesis library client & routes", () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    resetBridgeClient();
  });

  afterEach(() => {
    resetBridgeClient();
  });

  it("listTheses({ silent: true }) skips isLoading and preserves apiError on failure", async () => {
    let releasePending: (() => void) | null = null;
    let markStarted: (() => void) | null = null;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let mode: "http-error" | "network-error" = "http-error";
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/auth/session") return new Response(null, { status: 204 });
      if (url === "/api/theses") {
        if (mode === "http-error") {
          markStarted?.();
          await new Promise<void>((resolve) => {
            releasePending = resolve;
          });
          return makeResponse({ error: "逻辑库不可用" }, 500);
        }
        throw new Error("Network down");
      }
      return makeResponse({ message: "Not found" }, 404);
    });

    const client = createBridgeClient({
      fetchImpl,
      WebSocketImpl: MockWebSocket as unknown as WebSocketConstructor,
    });
    client.apiError.value = "既有前台错误";

    const pending = client.listTheses({ silent: true });
    await started;
    expect(client.isLoading.value).toBe(false);
    expect(client.apiError.value).toBe("既有前台错误");

    releasePending?.();
    await expect(pending).rejects.toThrow("逻辑库不可用");
    expect(client.isLoading.value).toBe(false);
    expect(client.apiError.value).toBe("既有前台错误");

    mode = "network-error";
    await expect(client.listTheses({ silent: true })).rejects.toThrow("Network down");
    expect(client.isLoading.value).toBe(false);
    expect(client.apiError.value).toBe("既有前台错误");
    client.disconnect();
  });

  it("supports thesis CRUD with updatedAt descending sync and filtered list queries", async () => {
    const older: ThesisRecord = {
      id: "thesis_001",
      symbol: "AAPL",
      name: "Apple",
      rating: "buy",
      coreClaim: "服务收入增速稳健",
      assumptions: [{ id: "a1", text: "毛利率维持高位", status: "pending", note: null }],
      killCriteria: ["服务增速低于 8%"],
      baselinePrice: 190,
      baselineCurrency: "USD",
      baselineAt: "2026-12-01T10:00:00.000Z",
      sourceSessionId: null,
      sourceTurnId: null,
      status: "active",
      reviewOutcome: null,
      reviewNote: null,
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
      archivedAt: null,
    };
    const newer: ThesisRecord = {
      ...older,
      id: "thesis_002",
      symbol: "NVDA",
      name: "NVIDIA",
      coreClaim: "数据中心需求延续",
      createdAt: "2026-12-05T10:00:00.000Z",
      updatedAt: "2026-12-05T10:00:00.000Z",
    };
    const created: ThesisRecord = {
      ...older,
      id: "thesis_003",
      symbol: "MSFT",
      name: "Microsoft",
      coreClaim: "Copilot 渗透提升",
      createdAt: "2026-12-03T10:00:00.000Z",
      updatedAt: "2026-12-03T10:00:00.000Z",
    };
    const updatedOlder: ThesisRecord = {
      ...older,
      assumptions: [{ id: "a1", text: "毛利率维持高位", status: "confirmed", note: null }],
      updatedAt: "2026-12-10T10:00:00.000Z",
    };

    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/auth/session") return new Response(null, { status: 204 });
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      requests.push({ url, method, ...(body !== undefined ? { body } : {}) });

      if (url === "/api/theses?status=active&symbol=AAPL" && method === "GET") {
        return makeResponse({ theses: [older] });
      }
      if (url === "/api/theses" && method === "GET") {
        return makeResponse({ theses: [older, newer] });
      }
      if (url === "/api/theses" && method === "POST") {
        return makeResponse({ thesis: created }, 201);
      }
      if (url === "/api/theses/thesis_001" && method === "PATCH") {
        return makeResponse({ thesis: updatedOlder });
      }
      if (url === "/api/theses/thesis_002" && method === "DELETE") {
        return makeResponse({ id: "thesis_002", deleted: true });
      }
      if (url === "/api/theses/thesis_003" && method === "DELETE") {
        return makeResponse({ id: "thesis_003", deleted: false });
      }
      return makeResponse({ message: "Not found" }, 404);
    });

    const client = createBridgeClient({
      fetchImpl,
      WebSocketImpl: MockWebSocket as unknown as WebSocketConstructor,
    });
    client.apiError.value = "保留错误";

    const silentLoaded = await client.listTheses({ silent: true });
    expect(silentLoaded.map((item) => item.id)).toEqual(["thesis_002", "thesis_001"]);
    expect(client.theses.value.map((item) => item.id)).toEqual(["thesis_002", "thesis_001"]);
    expect(client.apiError.value).toBe("保留错误");

    const filtered = await client.listTheses({ status: "active", symbol: " aapl " });
    expect(filtered.map((item) => item.id)).toEqual(["thesis_001"]);
    expect(requests.at(-1)).toEqual({
      url: "/api/theses?status=active&symbol=AAPL",
      method: "GET",
    });
    expect(client.apiError.value).toBeNull();

    // Restore full list before verifying create/update ordering
    await client.listTheses();
    const createRes = await client.createThesis({
      symbol: "MSFT",
      name: "Microsoft",
      rating: "buy",
      coreClaim: "Copilot 渗透提升",
      assumptions: [{ id: "a1", text: "毛利率维持高位", status: "pending", note: null }],
      killCriteria: ["服务增速低于 8%"],
      baselinePrice: 190,
      baselineCurrency: "USD",
      baselineAt: "2026-12-03T10:00:00.000Z",
    });
    expect(createRes.id).toBe("thesis_003");
    expect(client.theses.value.map((item) => item.id)).toEqual([
      "thesis_002",
      "thesis_003",
      "thesis_001",
    ]);

    const patchRes = await client.updateThesis("thesis_001", {
      assumptions: [{ id: "a1", text: "毛利率维持高位", status: "confirmed", note: null }],
    });
    expect(patchRes.assumptions[0]?.status).toBe("confirmed");
    expect(client.theses.value.map((item) => item.id)).toEqual([
      "thesis_001",
      "thesis_002",
      "thesis_003",
    ]);

    const delRes = await client.deleteThesis("thesis_002");
    expect(delRes).toEqual({ id: "thesis_002", deleted: true });
    expect(client.theses.value.map((item) => item.id)).toEqual(["thesis_001", "thesis_003"]);

    const notDeleted = await client.deleteThesis("thesis_003");
    expect(notDeleted).toEqual({ id: "thesis_003", deleted: false });
    expect(client.theses.value.map((item) => item.id)).toEqual(["thesis_001", "thesis_003"]);
    client.disconnect();
  });

  it("resolves /theses and /theses/:id routes in createAppRouter()", async () => {
    const router = createAppRouter();
    await router.push("/theses");
    expect(router.currentRoute.value.name).toBe("theses");
    expect(router.currentRoute.value.path).toBe("/theses");

    await router.push("/theses/thesis_abc123");
    expect(router.currentRoute.value.name).toBe("thesis");
    expect(router.currentRoute.value.params.id).toBe("thesis_abc123");
  });
});

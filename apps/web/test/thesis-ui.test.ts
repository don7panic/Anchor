// @vitest-environment happy-dom
import type {
  MarketQuote,
  ReportBundle,
  ResearchSession,
  SessionTurn,
  ThesisRecord,
} from "@anchor/shared";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import App from "../src/App.vue";
import WatchlistPanel from "../src/components/WatchlistPanel.vue";
import {
  type BridgeWebSocket,
  type WebSocketConstructor,
  resetBridgeClient,
  useBridgeClient,
} from "../src/composables/useBridgeClient.js";
import { WATCHLIST_STORAGE_KEY } from "../src/composables/useWatchlist.js";
import { createAppRouter } from "../src/router.js";

class MockWebSocket implements BridgeWebSocket {
  static instances: MockWebSocket[] = [];
  readyState = 1;
  private listeners = new Map<string, Array<(event: { data?: string }) => void>>();

  constructor(public readonly url: string) {
    MockWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (event: { data?: string }) => void): void {
    const existing = this.listeners.get(type) ?? [];
    existing.push(listener);
    this.listeners.set(type, existing);
  }

  send(_data: string): void {}
  close(): void {
    this.readyState = 3;
  }
}

function makeReportBundle(overrides: Partial<ReportBundle> = {}): ReportBundle {
  const evId = "ev_11111111";
  return {
    schemaVersion: 1,
    sessionId: "sess_aapl_1",
    title: "AAPL 深度研报",
    markdown: "# AAPL 深度研报\n\n服务业务高毛利持续扩张 [ev_11111111]。",
    generatedAt: "2026-12-19T10:00:00Z",
    frozenEvidence: [
      {
        evidenceId: evId,
        sessionId: "sess_aapl_1",
        kind: "data",
        source: "yahoo:quote",
        title: "AAPL Quote",
        asOf: "2026-12-19T10:00:00Z",
        summary: "AAPL trading at $200",
        rawPayload: { price: 200 },
        contentHash: "hash_1",
        createdAt: "2026-12-19T10:00:00Z",
      },
    ],
    audit: {
      validCitations: [evId],
      unusedEvidenceIds: [],
      missingCitations: [],
    },
    marketSnapshots: [
      {
        kind: "quote",
        symbol: "AAPL",
        name: "Apple Inc.",
        currency: "USD",
        asOf: "2026-12-19T10:00:00Z",
        evidenceId: evId,
        quote: { price: 200, changePercent: 1.5 },
      },
    ],
    researchOverview: {
      version: 1,
      verdict: {
        rating: "buy",
        summary: "服务业务高毛利与端侧 AI 换机周期驱动盈利增长。",
        evidenceIds: [evId],
        theses: [
          { text: "服务业务毛利率维持在 72% 以上", evidenceIds: [evId] },
          { text: "FY26 iPhone 出货量重回正增长", evidenceIds: [evId] },
        ],
        risks: [{ text: "中国区竞争加剧", evidenceIds: [evId] }],
        thesisKillers: [{ text: "服务营收连续两季同比负增长", evidenceIds: [evId] }],
      },
    },
    ...overrides,
  };
}

function makeSession(overrides: Partial<ResearchSession> = {}): ResearchSession {
  return {
    id: "sess_aapl_1",
    title: "AAPL 深度研报",
    ticker: "AAPL",
    status: "COMPLETED",
    preferredAgent: "agy",
    createdAt: "2026-12-19T09:50:00Z",
    updatedAt: "2026-12-19T10:00:00Z",
    ...overrides,
  };
}

function makeTurn(overrides: Partial<SessionTurn> = {}): SessionTurn {
  return {
    id: "turn_1",
    sessionId: "sess_aapl_1",
    turnIndex: 1,
    prompt: "分析 AAPL 基本面与估值",
    mode: "auto",
    agentId: "agy",
    skillId: "full-analysis",
    status: "COMPLETED",
    report: makeReportBundle(),
    createdAt: "2026-12-19T09:50:00Z",
    completedAt: "2026-12-19T10:00:00Z",
    ...overrides,
  };
}

function makeThesis(overrides: Partial<ThesisRecord> = {}): ThesisRecord {
  return {
    id: "thesis_aapl0001",
    symbol: "AAPL",
    name: "Apple Inc.",
    rating: "buy",
    coreClaim: "服务业务高毛利与端侧 AI 换机周期驱动盈利增长。",
    assumptions: [
      { id: "a1", text: "服务业务毛利率维持在 72% 以上", status: "pending" },
      { id: "a2", text: "FY26 iPhone 出货量重回正增长", status: "pending" },
    ],
    killCriteria: ["服务营收连续两季同比负增长"],
    baselinePrice: 200,
    baselineCurrency: "USD",
    baselineAt: "2026-12-19T10:00:00Z",
    sourceSessionId: "sess_aapl_1",
    sourceTurnId: "turn_1",
    status: "active",
    reviewOutcome: null,
    reviewNote: null,
    createdAt: "2026-12-19T10:00:00Z",
    updatedAt: "2026-12-19T10:00:00Z",
    archivedAt: null,
    ...overrides,
  };
}

interface MockBridgeOptions {
  sessions?: ResearchSession[];
  turnsBySession?: Record<string, SessionTurn[]>;
  theses?: ThesisRecord[];
  quotesBySymbol?: Record<string, MarketQuote | null>;
  failThesesList?: boolean;
  failThesisPatch?: boolean;
  onCreateSession?: (body: Record<string, unknown>) => void;
  onCreateThesis?: (body: Record<string, unknown>) => void;
  onUpdateThesis?: (id: string, body: Record<string, unknown>) => void;
}

function setupMockBridge(options: MockBridgeOptions = {}) {
  const sessions = [...(options.sessions ?? [makeSession()])];
  const turnsBySession = options.turnsBySession ?? {
    sess_aapl_1: [makeTurn()],
  };
  let theses = [...(options.theses ?? [])];
  const quotesBySymbol = options.quotesBySymbol ?? {
    AAPL: {
      symbol: "AAPL",
      name: "Apple Inc.",
      price: 220,
      currency: "USD",
      changePercent: 2.1,
      asOf: "2026-12-20T10:00:00Z",
    },
  };

  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const rawUrl =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(rawUrl, "http://127.0.0.1:4318");
    const path = url.pathname;
    const method = (init?.method ?? "GET").toUpperCase();

    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json" },
      });

    if (path === "/auth/session" && method === "POST") {
      return new Response(null, { status: 204 });
    }
    if (path === "/api/preflight" && method === "GET") {
      return json({
        agents: [
          {
            id: "agy",
            name: "Antigravity",
            command: "agy",
            available: true,
            enabled: true,
          },
        ],
        datasources: {
          yahoo: true,
          longport: { configured: false },
        },
        preference: { agentId: "agy" },
      });
    }
    if (path === "/api/datasources" && method === "GET") {
      return json({ providers: [] });
    }
    if (path === "/api/skills" && method === "GET") {
      return json({ skills: [] });
    }
    if (path === "/api/portfolio" && method === "GET") {
      return json({ connected: false, positions: [] });
    }
    if (path === "/api/preference" && method === "PUT") {
      return json({ preference: { agentId: "agy" } });
    }
    if (path === "/api/sessions" && method === "GET") {
      return json({ sessions });
    }
    if (path === "/api/sessions" && method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      options.onCreateSession?.(body);
      const created: ResearchSession = {
        id: `sess_review_${sessions.length + 1}`,
        title: String(body.prompt ?? "").slice(0, 40) || "新研究",
        ticker: typeof body.ticker === "string" ? body.ticker : null,
        status: "RUNNING",
        preferredAgent: String(body.agentId ?? "agy"),
        createdAt: "2026-12-20T12:00:00Z",
        updatedAt: "2026-12-20T12:00:00Z",
      };
      sessions.unshift(created);
      return json({ session: created }, 201);
    }
    const sessionMatch = /^\/api\/sessions\/([^/]+)$/.exec(path);
    if (sessionMatch && method === "GET") {
      const id = decodeURIComponent(sessionMatch[1] ?? "");
      const session = sessions.find((s) => s.id === id);
      if (!session) return json({ error: "Not found" }, 404);
      const turns = turnsBySession[id] ?? [];
      return json({
        session,
        turns,
        events: [],
        evidence: turns.flatMap((t) => t.report?.frozenEvidence ?? []),
        report: turns.at(-1)?.report ?? null,
      });
    }
    if (path === "/api/market/quote" && method === "GET") {
      const symbol = (url.searchParams.get("symbol") ?? "").toUpperCase();
      return json({ symbol, quote: quotesBySymbol[symbol] ?? null });
    }
    if (path === "/api/theses" && method === "GET") {
      if (options.failThesesList) {
        return json({ error: "theses unavailable" }, 500);
      }
      return json({ theses });
    }
    if (path === "/api/theses" && method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      options.onCreateThesis?.(body);
      const now = "2026-12-20T11:00:00Z";
      const created: ThesisRecord = {
        id: `thesis_new_${theses.length + 1}`,
        symbol: String(body.symbol ?? "AAPL"),
        name: (body.name as string | null) ?? null,
        rating: (body.rating as ThesisRecord["rating"]) ?? "buy",
        coreClaim: String(body.coreClaim ?? ""),
        assumptions: (body.assumptions as ThesisRecord["assumptions"]) ?? [],
        killCriteria: (body.killCriteria as string[]) ?? [],
        baselinePrice: (body.baselinePrice as number | null) ?? null,
        baselineCurrency: (body.baselineCurrency as string | null) ?? null,
        baselineAt: (body.baselineAt as string | null) ?? now,
        sourceSessionId: (body.sourceSessionId as string | null) ?? null,
        sourceTurnId: (body.sourceTurnId as string | null) ?? null,
        status: "active",
        reviewOutcome: null,
        reviewNote: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
      };
      theses = [created, ...theses];
      return json({ thesis: created }, 201);
    }
    const thesisMatch = /^\/api\/theses\/([^/]+)$/.exec(path);
    if (thesisMatch && method === "PATCH") {
      const id = decodeURIComponent(thesisMatch[1] ?? "");
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      options.onUpdateThesis?.(id, body);
      if (options.failThesisPatch) {
        return json({ error: "更新失败" }, 500);
      }
      const existing = theses.find((t) => t.id === id);
      if (!existing) return json({ error: "Not found" }, 404);
      const now = "2026-12-20T11:30:00Z";
      const nextStatus = (body.status as ThesisRecord["status"] | undefined) ?? existing.status;
      const updated: ThesisRecord = {
        ...existing,
        ...(body.assumptions !== undefined
          ? { assumptions: body.assumptions as ThesisRecord["assumptions"] }
          : {}),
        ...(body.status !== undefined ? { status: nextStatus } : {}),
        ...(body.reviewOutcome !== undefined
          ? { reviewOutcome: body.reviewOutcome as ThesisRecord["reviewOutcome"] }
          : {}),
        ...(body.reviewNote !== undefined ? { reviewNote: body.reviewNote as string | null } : {}),
        updatedAt: now,
        archivedAt: nextStatus === "archived" ? now : null,
      };
      theses = theses.map((t) => (t.id === id ? updated : t));
      return json({ thesis: updated });
    }
    if (thesisMatch && method === "DELETE") {
      const id = decodeURIComponent(thesisMatch[1] ?? "");
      theses = theses.filter((t) => t.id !== id);
      return json({ id, deleted: true });
    }
    return json({ error: `Unhandled ${method} ${path}` }, 404);
  });

  useBridgeClient({
    baseUrl: "http://127.0.0.1:4318",
    fetchImpl: fetchMock as unknown as typeof fetch,
    WebSocketImpl: MockWebSocket as unknown as WebSocketConstructor,
  });

  return { fetchMock };
}

beforeEach(() => {
  MockWebSocket.instances = [];
  const storage = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
    clear: () => storage.clear(),
  };
  vi.stubGlobal("localStorage", mockStorage);
  vi.stubGlobal("sessionStorage", mockStorage);
  Object.defineProperty(window, "localStorage", { configurable: true, value: mockStorage });
  Object.defineProperty(window, "sessionStorage", { configurable: true, value: mockStorage });
  resetBridgeClient();
});

afterEach(() => {
  resetBridgeClient();
  vi.unstubAllGlobals();
});

describe("Thesis Library UI integration (TC-FE-C1..C6)", () => {
  it("TC-FE-C1: shows save-thesis buttons for completed non-plan report and hides them for plan mode", async () => {
    const planSession = makeSession({ id: "sess_plan_1", title: "AAPL 研究计划" });
    const planTurn = makeTurn({
      id: "turn_plan",
      sessionId: "sess_plan_1",
      mode: "plan",
      report: makeReportBundle({ sessionId: "sess_plan_1" }),
    });
    setupMockBridge({
      sessions: [makeSession(), planSession],
      turnsBySession: {
        sess_aapl_1: [makeTurn()],
        sess_plan_1: [planTurn],
      },
    });

    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();

    // Open completed non-plan session
    await wrapper.get('[data-testid="session-item-sess_aapl_1"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-testid="header-save-thesis-btn"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="report-save-thesis-btn"]').exists()).toBe(true);

    // Switch to plan-mode session -> both buttons hidden
    await wrapper.get('[data-testid="session-item-sess_plan_1"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-testid="header-save-thesis-btn"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="report-save-thesis-btn"]').exists()).toBe(false);

    wrapper.unmount();
  });

  it("TC-FE-C2: prefills SaveThesisDialog from report, submits POST /api/theses and adds symbol to watchlist", async () => {
    let createdPayload: Record<string, unknown> | null = null;
    setupMockBridge({
      onCreateThesis: (body) => {
        createdPayload = body;
      },
    });

    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();

    await wrapper.get('[data-testid="session-item-sess_aapl_1"]').trigger("click");
    await flushPromises();

    await wrapper.get('[data-testid="header-save-thesis-btn"]').trigger("click");
    await flushPromises();

    const symbolInput = document.body.querySelector(
      '[data-testid="save-thesis-symbol-input"]',
    ) as HTMLInputElement | null;
    const coreClaimInput = document.body.querySelector(
      '[data-testid="save-thesis-core-claim-input"]',
    ) as HTMLTextAreaElement | null;
    const watchlistCheckbox = document.body.querySelector(
      '[data-testid="save-thesis-watchlist-checkbox"]',
    ) as HTMLInputElement | null;

    expect(symbolInput?.value).toBe("AAPL");
    expect(coreClaimInput?.value).toContain("服务业务高毛利");
    expect(watchlistCheckbox?.checked).toBe(true);

    // Add a new kill criterion and submit
    const addKillBtn = document.body.querySelector(
      '[data-testid="save-thesis-add-kill-btn"]',
    ) as HTMLButtonElement | null;
    addKillBtn?.click();
    await nextTick();

    const secondKillInput = document.body.querySelector(
      '[data-testid="save-thesis-kill-input-1"]',
    ) as HTMLInputElement | null;
    expect(secondKillInput).not.toBeNull();
    if (secondKillInput) {
      secondKillInput.value = "毛利率跌破 40%";
      secondKillInput.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await nextTick();

    const submitBtn = document.body.querySelector(
      '[data-testid="save-thesis-submit-btn"]',
    ) as HTMLButtonElement | null;
    submitBtn?.click();
    await flushPromises();

    expect(createdPayload).not.toBeNull();
    expect(createdPayload?.symbol).toBe("AAPL");
    expect(createdPayload?.baselinePrice).toBe(200);
    expect(createdPayload?.baselineCurrency).toBe("USD");
    expect(createdPayload?.killCriteria).toEqual(["服务营收连续两季同比负增长", "毛利率跌破 40%"]);

    // Synced to watchlist localStorage
    const savedWatchlist = JSON.parse(window.localStorage.getItem(WATCHLIST_STORAGE_KEY) ?? "[]");
    expect(savedWatchlist).toContain("AAPL");

    wrapper.unmount();
  });

  it("TC-FE-C3: WatchlistPanel renders sibling thesis pill with same-currency return and isolates cross-currency", async () => {
    const aaplThesis = makeThesis({
      id: "thesis_aapl",
      symbol: "AAPL",
      rating: "buy",
      baselinePrice: 200,
      baselineCurrency: "USD",
    });
    const btcThesis = makeThesis({
      id: "thesis_btc",
      symbol: "BTC-USD",
      rating: "hold",
      baselinePrice: 50000,
      baselineCurrency: "USDT",
    });

    const wrapper = mount(WatchlistPanel, {
      props: {
        items: [
          {
            symbol: "AAPL",
            quote: {
              symbol: "AAPL",
              name: "Apple Inc.",
              price: 220,
              currency: "USD",
              changePercent: 1.25,
              asOf: "2026-12-20T10:00:00Z",
            },
            source: "market",
            loading: false,
          },
          {
            symbol: "BTC-USD",
            quote: {
              symbol: "BTC-USD",
              name: "Bitcoin",
              price: 60000,
              currency: "USD",
              changePercent: 3.5,
              asOf: "2026-12-20T10:00:00Z",
            },
            source: "market",
            loading: false,
          },
        ],
        activeThesesBySymbol: {
          AAPL: aaplThesis,
          "BTC-USD": btcThesis,
        },
      },
    });

    // No nested <button> inside <button>
    expect(wrapper.findAll("button button").length).toBe(0);
    // Existing daily change badge preserved
    expect(wrapper.findAll('[title="当日涨跌幅"]').length).toBe(2);

    // Same-currency AAPL shows +10.00% thesis return
    const aaplPill = wrapper.get('[data-testid="watchlist-thesis-pill-AAPL"]');
    expect(aaplPill.text()).toContain("买");
    const aaplReturn = aaplPill.find('[title="研判至今涨跌幅"]');
    expect(aaplReturn.exists()).toBe(true);
    expect(aaplReturn.text()).toContain("+10.00%");

    // Cross-currency BTC-USD (USDT vs USD) shows rating only, NO return pct
    const btcPill = wrapper.get('[data-testid="watchlist-thesis-pill-BTC-USD"]');
    expect(btcPill.text()).toContain("持");
    expect(btcPill.find('[title="研判至今涨跌幅"]').exists()).toBe(false);

    // Clicking pill emits openThesis(thesisId)
    await aaplPill.trigger("click");
    expect(wrapper.emitted("openThesis")).toEqual([["thesis_aapl"]]);

    wrapper.unmount();
  });

  it("TC-FE-C4: ThesisLibraryView supports assumption toggle with failure rollback, archive review, and one-click AI review", async () => {
    let createdReviewBody: Record<string, unknown> | null = null;
    let patchShouldFail = true;

    const initialThesis = makeThesis();
    const { fetchMock } = setupMockBridge({
      theses: [initialThesis],
      onCreateSession: (body) => {
        createdReviewBody = body;
      },
    });

    // Wrap fetchMock to fail the first PATCH and succeed on subsequent PATCHes
    const originalImpl = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input, init) => {
      const rawUrl =
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (
        rawUrl.includes("/api/theses/") &&
        (init?.method ?? "GET").toUpperCase() === "PATCH" &&
        patchShouldFail
      ) {
        patchShouldFail = false;
        return new Response(JSON.stringify({ error: "服务器错误" }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (!originalImpl) throw new Error("Missing original fetch mock implementation");
      return originalImpl(input, init);
    });

    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();

    // Open Thesis Library from Sidebar
    await wrapper.get('[data-testid="sidebar-theses-btn"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-testid="thesis-library-view"]').exists()).toBe(true);
    expect(wrapper.get('[data-testid="thesis-detail-symbol"]').text()).toBe("AAPL");

    // 1. Optimistic assumption toggle fails -> rolls back to pending
    await wrapper.get('[data-testid="assumption-status-a1-confirmed"]').trigger("click");
    await flushPromises();
    expect(
      wrapper.get('[data-testid="assumption-status-a1-pending"]').attributes("aria-pressed"),
    ).toBe("true");
    expect(
      wrapper.get('[data-testid="assumption-status-a1-confirmed"]').attributes("aria-pressed"),
    ).toBe("false");

    // 2. Second attempt succeeds -> persists confirmed
    await wrapper.get('[data-testid="assumption-status-a1-confirmed"]').trigger("click");
    await flushPromises();
    expect(
      wrapper.get('[data-testid="assumption-status-a1-confirmed"]').attributes("aria-pressed"),
    ).toBe("true");

    // 3. One-click AI review creates a new session with original thesis & kill criteria
    await wrapper.get('[data-testid="thesis-review-btn"]').trigger("click");
    await flushPromises();
    expect(createdReviewBody).not.toBeNull();
    expect(createdReviewBody?.ticker).toBe("AAPL");
    expect(String(createdReviewBody?.prompt)).toContain("服务业务高毛利");
    expect(String(createdReviewBody?.prompt)).toContain("服务营收连续两季同比负增长");
    expect(String(createdReviewBody?.prompt)).toContain("[已兑现]");
    // Navigated out of thesis library to the new session
    expect(wrapper.find('[data-testid="thesis-library-view"]').exists()).toBe(false);

    // 4. Return to Thesis Library and archive with review outcome + note
    await wrapper.get('[data-testid="sidebar-theses-btn"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-testid="thesis-open-archive-btn"]').trigger("click");
    await nextTick();
    await wrapper.get('[data-testid="archive-outcome-right_logic_profit"]').trigger("click");
    await wrapper
      .get('[data-testid="thesis-review-note-input"]')
      .setValue("服务毛利率超预期，逻辑验证成功。");
    await wrapper.get('[data-testid="thesis-confirm-archive-btn"]').trigger("click");
    await flushPromises();

    // Switch to archived tab and verify review outcome + note
    await wrapper.get('[data-testid="thesis-tab-archived"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-testid="thesis-archived-outcome"]').text()).toContain("逻辑对赚钱");
    expect(wrapper.get('[data-testid="thesis-archived-note"]').text()).toContain(
      "服务毛利率超预期",
    );

    wrapper.unmount();
  });

  it("TC-FE-C5: handles orphan sourceSessionId gracefully and keeps silent /api/theses failure from polluting apiError", async () => {
    const orphanThesis = makeThesis({
      id: "thesis_orphan",
      sourceSessionId: "sess_deleted_999",
    });

    // First verify silent failure on mount does not set apiError
    setupMockBridge({
      sessions: [],
      failThesesList: true,
    });
    const wrapperFail = mount(App, { attachTo: document.body });
    await flushPromises();
    expect(wrapperFail.find('[data-testid="api-error-alert"]').exists()).toBe(false);
    wrapperFail.unmount();

    // Second verify orphan source session shows "原研报已移除"
    resetBridgeClient();
    setupMockBridge({
      sessions: [],
      theses: [orphanThesis],
    });
    const wrapperOrphan = mount(App, { attachTo: document.body });
    await flushPromises();
    await wrapperOrphan.get('[data-testid="sidebar-theses-btn"]').trigger("click");
    await flushPromises();
    expect(wrapperOrphan.find('[data-testid="thesis-source-session-btn"]').exists()).toBe(false);
    expect(wrapperOrphan.get('[data-testid="thesis-source-session-missing"]').text()).toContain(
      "原研报已移除",
    );
    wrapperOrphan.unmount();
  });

  it("TC-FE-C6: supports /theses and /theses/:id routes with vue-router as well as routerless fallback", async () => {
    const thesis1 = makeThesis({ id: "thesis_1", symbol: "AAPL" });
    const thesis2 = makeThesis({ id: "thesis_2", symbol: "NVDA", name: "NVIDIA" });
    setupMockBridge({
      theses: [thesis1, thesis2],
    });

    const router = createAppRouter();
    await router.push("/theses/thesis_2");
    await router.isReady();

    const wrapper = mount(App, {
      global: { plugins: [router] },
      attachTo: document.body,
    });
    await flushPromises();

    expect(wrapper.find('[data-testid="thesis-library-view"]').exists()).toBe(true);
    expect(wrapper.get('[data-testid="thesis-detail-symbol"]').text()).toBe("NVDA");

    // Clicking thesis_1 updates route to /theses/thesis_1
    await wrapper.get('[data-testid="thesis-list-item-thesis_1"]').trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe("/theses/thesis_1");
    expect(wrapper.get('[data-testid="thesis-detail-symbol"]').text()).toBe("AAPL");

    wrapper.unmount();
  });
});

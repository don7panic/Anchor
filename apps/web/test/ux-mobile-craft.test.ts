// @vitest-environment happy-dom
import type { EvidenceRecord, PortfolioSnapshot, ReportBundle } from "@anchor/shared";
import { WORKBENCH_SCHEMA_VERSION } from "@anchor/shared";
import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import App from "../src/App.vue";
import {
  type BridgeWebSocket,
  type WebSocketConstructor,
  resetBridgeClient,
  useBridgeClient,
} from "../src/composables/useBridgeClient.js";

class StubSocket implements BridgeWebSocket {
  readyState = 1;
  send(): void {}
  close(): void {}
}

function makeEvidence(overrides: Partial<EvidenceRecord> = {}): EvidenceRecord {
  return {
    evidenceId: "ev_11111111",
    sessionId: "sess_mobile_1",
    kind: "data",
    source: "Longbridge",
    title: "0700.HK 财报与行情",
    url: "https://www.longbridge.cn/quote/0700.HK",
    asOf: "2026-12-19T09:00:00Z",
    summary: "腾讯控股核心业务稳健增长。",
    rawPayload: { price: 420.5 },
    contentHash: "hash_1111",
    createdAt: "2026-12-19T09:00:00Z",
    ...overrides,
  };
}

function setupMediaQueryMock() {
  const listeners = new Map<string, Set<(event: MediaQueryListEvent) => void>>();
  const matchStates = new Map<string, boolean>();

  const matchMediaMock = vi.fn((query: string) => {
    const qListeners = listeners.get(query) ?? new Set<(event: MediaQueryListEvent) => void>();
    listeners.set(query, qListeners);
    return {
      get matches() {
        return matchStates.get(query) ?? false;
      },
      media: query,
      onchange: null,
      addEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => {
        qListeners.add(cb);
      },
      removeEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => {
        qListeners.delete(cb);
      },
      addListener: (cb: (event: MediaQueryListEvent) => void) => {
        qListeners.add(cb);
      },
      removeListener: (cb: (event: MediaQueryListEvent) => void) => {
        qListeners.delete(cb);
      },
      dispatchEvent: () => true,
    } as unknown as MediaQueryList;
  });

  vi.stubGlobal("matchMedia", matchMediaMock);

  return {
    setMatches(query: string, matches: boolean) {
      matchStates.set(query, matches);
      const qListeners = listeners.get(query);
      if (qListeners) {
        const event = { matches, media: query } as MediaQueryListEvent;
        for (const cb of qListeners) {
          cb(event);
        }
      }
    },
  };
}

async function flushUi(): Promise<void> {
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 15));
  await nextTick();
}

function createWorkbenchFetch(options: {
  portfolio?: PortfolioSnapshot;
  sessionTitle?: string;
  sessionTicker?: string;
  reportBundle?: ReportBundle;
  agents?: Array<{ id: string; name: string; available: boolean; command: string }>;
  onCreateSession?: (body: Record<string, unknown>) => void;
}) {
  const sessionId = "sess_mobile_1";
  const ticker = options.sessionTicker ?? "0700.HK";
  const title = options.sessionTitle ?? "0700.HK 研究分析";
  const bundle: ReportBundle = options.reportBundle ?? {
    schemaVersion: 1,
    sessionId,
    title,
    markdown: [
      "## 核心结论",
      "腾讯游戏与广告保持稳健 [ev_11111111]。",
      "## 估值与风险",
      "当前估值处于历史中枢下方 [ev_11111111]。",
    ].join("\n\n"),
    frozenEvidence: [makeEvidence({ sessionId })],
    audit: {
      validCitations: ["ev_11111111"],
      missingCitations: [],
      unusedEvidenceIds: [],
    },
    generatedAt: "2026-12-19T10:00:00Z",
  };

  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url === "/auth/session") return new Response(null, { status: 204 });
    if (url.endsWith("/api/research-preference")) {
      return new Response(typeof init?.body === "string" ? init.body : "{}", { status: 200 });
    }
    if (url.endsWith("/api/preflight")) {
      return new Response(
        JSON.stringify({
          preference: { agentId: "agy" },
          agents: options.agents ?? [
            { id: "agy", name: "Antigravity", available: true, command: "agy" },
          ],
          datasources: { yahoo: true, longport: { configured: true } },
        }),
        { status: 200 },
      );
    }
    if (url.endsWith("/api/datasources")) {
      return new Response(
        JSON.stringify({
          yahoo: { enabled: true },
          longport: { enabled: true, configured: true, masked: "lp_***" },
        }),
        { status: 200 },
      );
    }
    if (url.endsWith("/api/skills")) {
      return new Response(JSON.stringify({ skills: [] }), { status: 200 });
    }
    if (url.endsWith("/api/portfolio")) {
      return new Response(
        JSON.stringify(
          options.portfolio ?? {
            connectorId: "longport",
            connectorName: "Longbridge",
            connected: false,
            portfolioSupported: true,
            syncedAt: "2026-12-19T10:00:00Z",
            positions: [],
          },
        ),
        { status: 200 },
      );
    }
    if (url.endsWith("/api/sessions") && method === "GET") {
      return new Response(
        JSON.stringify({
          sessions: [
            {
              id: sessionId,
              title,
              ticker,
              status: "COMPLETED",
              preferredAgent: "agy",
              createdAt: "2026-12-19T09:50:00Z",
              updatedAt: "2026-12-19T10:00:00Z",
            },
          ],
        }),
        { status: 200 },
      );
    }
    if (url.endsWith("/api/sessions") && method === "POST") {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      options.onCreateSession?.(body);
      return new Response(
        JSON.stringify({
          session: {
            id: "sess_checkup_1",
            title: "组合体检",
            ticker: null,
            status: "RUNNING",
            preferredAgent: "agy",
            createdAt: "2026-12-19T10:05:00Z",
            updatedAt: "2026-12-19T10:05:00Z",
          },
          turn: {
            id: "turn_checkup_1",
            sessionId: "sess_checkup_1",
            turnIndex: 1,
            prompt: String(body.prompt ?? ""),
            mode: "auto",
            agentId: "agy",
            skillId: typeof body.skillId === "string" ? body.skillId : null,
            status: "RUNNING",
            report: null,
            createdAt: "2026-12-19T10:05:00Z",
            completedAt: null,
          },
        }),
        { status: 201 },
      );
    }
    if (url.endsWith(`/api/sessions/${sessionId}`) && method === "GET") {
      return new Response(
        JSON.stringify({
          session: {
            id: sessionId,
            title,
            ticker,
            status: "COMPLETED",
            preferredAgent: "agy",
            createdAt: "2026-12-19T09:50:00Z",
            updatedAt: "2026-12-19T10:00:00Z",
          },
          turns: [
            {
              id: "turn_1",
              sessionId,
              turnIndex: 1,
              prompt: "分析腾讯控股基本面与估值",
              mode: "auto",
              agentId: "agy",
              skillId: "company-snapshot",
              status: "COMPLETED",
              report: bundle,
              createdAt: "2026-12-19T09:50:00Z",
              completedAt: "2026-12-19T10:00:00Z",
            },
          ],
          events: [
            {
              seq: 1,
              sessionId,
              turnId: "turn_1",
              timestamp: "2026-12-19T09:55:00Z",
              schemaVersion: WORKBENCH_SCHEMA_VERSION,
              type: "tool.called",
              toolName: "longport_quote",
              callId: "c1",
              source: "longport:quote",
              status: "succeeded",
              durationMs: 35,
              evidenceId: "ev_11111111",
            },
          ],
          evidence: bundle.frozenEvidence,
          report: bundle,
        }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
  });
}

describe("UX Mobile & Craft Integration (App.vue + ResearchContext.vue)", () => {
  const mountedWrappers: Array<{ unmount: () => void }> = [];

  afterEach(() => {
    while (mountedWrappers.length > 0) {
      mountedWrappers.pop()?.unmount();
    }
    resetBridgeClient();
    document.body.innerHTML = "";
    window.sessionStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("TC-HOME-01: renders A-share subtitle, responsive flex-wrap pulse strip, and formatted prices/pnl", async () => {
    setupMediaQueryMock();
    const portfolio: PortfolioSnapshot = {
      connectorId: "longport",
      connectorName: "Longbridge",
      connected: true,
      portfolioSupported: true,
      syncedAt: "2026-12-19T10:00:00Z",
      positions: [
        {
          symbol: "0700.HK",
          name: "腾讯控股",
          quantity: 1200,
          costPrice: 380,
          lastPrice: 1234.5,
          marketValue: 1481400,
          currency: "HKD",
          pnlPct: -1,
          weightPct: 42.5,
        },
        {
          symbol: "NVDA",
          name: "英伟达",
          quantity: 50,
          costPrice: 100,
          lastPrice: 140,
          marketValue: 7000,
          currency: "USD",
          pnlPct: 0,
          weightPct: 20,
        },
      ],
    };

    useBridgeClient({
      fetchImpl: createWorkbenchFetch({ portfolio }),
      WebSocketImpl: StubSocket as unknown as WebSocketConstructor,
      autoReconnect: false,
    });

    const wrapper = mount(App, { attachTo: document.body });
    mountedWrappers.push(wrapper);
    await flushUi();

    expect(wrapper.get('[data-testid="mobile-header"]').exists()).toBe(true);
    expect(wrapper.get('[data-testid="research-home"]').text()).toContain(
      "输入 A 股、港美股公司名或市场主题",
    );

    const pulse = wrapper.get('[data-testid="home-market-pulse"]');
    expect(pulse.classes()).toContain("flex-wrap");
    expect(pulse.classes()).toContain("sm:flex-nowrap");
    expect(pulse.classes()).toContain("sm:fade-mask-right");
    expect(pulse.text()).toContain("1,234.50");
    expect(pulse.text()).toContain("-1.00%");
    expect(pulse.text()).toContain("140.00");
    expect(pulse.text()).toContain("0.00%");
  });

  it("TC-HDR-01, TC-TOC-01, TC-DOCK-01, TC-TRACE-02: merges mobile header, deduplicates title, opens/auto-closes TOC sheet, renders fade mask and constrains trace drawer width", async () => {
    const mq = setupMediaQueryMock();
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 1;
    });

    const portfolio: PortfolioSnapshot = {
      connectorId: "longport",
      connectorName: "Longbridge",
      connected: true,
      portfolioSupported: true,
      syncedAt: "2026-12-19T10:00:00Z",
      positions: [
        {
          symbol: "0700.HK",
          name: "腾讯控股",
          quantity: 1200,
          costPrice: 425,
          lastPrice: 420.75,
          marketValue: 504900,
          currency: "HKD",
          pnlPct: -1,
          weightPct: 35.2,
        },
      ],
    };

    const client = useBridgeClient({
      fetchImpl: createWorkbenchFetch({
        portfolio,
        sessionTicker: "0700.HK",
        sessionTitle: "0700.HK 研究分析",
      }),
      WebSocketImpl: StubSocket as unknown as WebSocketConstructor,
      autoReconnect: false,
    });

    const wrapper = mount(App, { attachTo: document.body });
    mountedWrappers.push(wrapper);
    await flushUi();

    await client.loadSession("sess_mobile_1");
    await flushUi();

    // TC-HDR-01: mobile-header hidden in session view; conversation-header merges sidebar + toc buttons and deduplicates title
    expect(wrapper.find('[data-testid="mobile-header"]').exists()).toBe(false);
    const header = wrapper.get('[data-testid="conversation-header"]');
    expect(header.classes()).toContain("px-2.5");
    expect(header.classes()).toContain("gap-1");
    expect(header.find('[data-testid="mobile-sidebar-btn"]').exists()).toBe(true);
    expect(header.find('[data-testid="mobile-toc-btn"]').exists()).toBe(true);

    const headerText = header.text();
    expect(headerText).toContain("0700.HK");
    expect(headerText).toContain("研究分析");
    expect(headerText.match(/0700\.HK/g)?.length).toBe(1);

    // TC-DOCK-01: followup composer dock has >= 96px pointer-events-none fade mask & pb-48 stream padding
    const dock = wrapper.get('[data-testid="followup-composer-dock"]');
    const fade = dock.get('[data-testid="followup-composer-fade"]');
    expect(fade.classes()).toContain("min-h-[96px]");
    expect(fade.classes()).toContain("pointer-events-none");
    expect(wrapper.get('[data-testid="conversation-stream"]').classes()).toContain("pb-48");

    // TC-TOC-01: open mobile TOC Bottom Sheet, verify position formatting & TOC items, click item closes sheet
    await header.get('[data-testid="mobile-toc-btn"]').trigger("click");
    await flushUi();

    const sheetCard = document.body.querySelector('[data-testid="sheet-position-card"]');
    expect(sheetCard).not.toBeNull();
    expect(sheetCard?.textContent).toContain("1,200 股");
    expect(sheetCard?.textContent).toContain("-1.00%");

    const mobileToc = document.body.querySelector('[data-testid="report-toc-mobile"]');
    expect(mobileToc).not.toBeNull();
    const firstTocBtn = mobileToc?.querySelector("button");
    expect(firstTocBtn).not.toBeNull();
    firstTocBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flushUi();

    expect(rafSpy).toHaveBeenCalled();
    expect(document.body.querySelector('[data-testid="report-toc-mobile"]')).toBeNull();

    // Re-open TOC Bottom Sheet and simulate crossing min-width: 768px -> auto-closes without leaving overlay
    await header.get('[data-testid="mobile-toc-btn"]').trigger("click");
    await flushUi();
    expect(document.body.querySelector('[data-testid="report-toc-mobile"]')).not.toBeNull();

    mq.setMatches("(min-width: 768px)", true);
    await flushUi();
    expect(document.body.querySelector('[data-testid="report-toc-mobile"]')).toBeNull();
    expect(document.body.querySelector('[data-testid="sheet-position-card"]')).toBeNull();

    // TC-TRACE-02: Trace drawer width constrained to sm:max-w-[580px] lg:max-w-[620px]
    await header.get('[data-testid="header-trace-btn"]').trigger("click");
    await flushUi();

    const traceDrawerContent = document.body
      .querySelector('[data-testid="process-evidence-drawer"]')
      ?.closest('[role="dialog"]');
    expect(traceDrawerContent).not.toBeNull();
    const dialogClasses = traceDrawerContent?.getAttribute("class") ?? "";
    expect(dialogClasses).toContain("sm:max-w-[580px]");
    expect(dialogClasses).toContain("lg:max-w-[620px]");
    expect(dialogClasses).not.toContain("lg:max-w-[980px]");
  });

  it("TC-F7-01 & TC-F7-02: TOC active item tracks top 28% viewport threshold and switches to last item near bottom", async () => {
    setupMediaQueryMock();
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb: FrameRequestCallback) => {
      queueMicrotask(() => cb(0));
      return 1;
    });

    const client = useBridgeClient({
      fetchImpl: createWorkbenchFetch({}),
      WebSocketImpl: StubSocket as unknown as WebSocketConstructor,
      autoReconnect: false,
    });

    const wrapper = mount(App, { attachTo: document.body });
    mountedWrappers.push(wrapper);
    await flushUi();

    await client.loadSession("sess_mobile_1");
    await flushUi();

    const scrollContainer = wrapper.get('[data-testid="conversation-stream"]')
      .element as HTMLElement;
    expect(scrollContainer).not.toBeNull();

    // Mock viewport geometry: clientHeight = 800 => 28% = 224 (within [140, 260]), threshold = 0 + 224 = 224
    let mockScrollTop = 0;
    Object.defineProperty(scrollContainer, "clientHeight", { configurable: true, get: () => 800 });
    Object.defineProperty(scrollContainer, "scrollHeight", { configurable: true, get: () => 2000 });
    Object.defineProperty(scrollContainer, "scrollTop", {
      configurable: true,
      get: () => mockScrollTop,
      set: (v: number) => {
        mockScrollTop = v;
      },
    });
    vi.spyOn(scrollContainer, "getBoundingClientRect").mockReturnValue({
      top: 0,
      bottom: 800,
      left: 0,
      right: 1000,
      width: 1000,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const headings = Array.from(scrollContainer.querySelectorAll<HTMLElement>("article h2"));
    const firstHeading = headings[0];
    const secondHeading = headings[1];
    expect(firstHeading).toBeDefined();
    expect(secondHeading).toBeDefined();
    const sourcesEl = scrollContainer.querySelector<HTMLElement>("#section-sources");
    expect(sourcesEl).not.toBeNull();
    if (!firstHeading || !secondHeading || !sourcesEl) {
      throw new Error("Expected headings and sources section to exist");
    }

    // TC-F7-02: second heading enters top 28% zone (top = 200 <= 224, > 140)
    const rectAt = (top: number): DOMRect =>
      ({
        top,
        bottom: top + 40,
        left: 0,
        right: 500,
        width: 500,
        height: 40,
        x: 0,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;

    vi.spyOn(firstHeading, "getBoundingClientRect").mockReturnValue(rectAt(-120));
    vi.spyOn(secondHeading, "getBoundingClientRect").mockReturnValue(rectAt(200));
    vi.spyOn(sourcesEl, "getBoundingClientRect").mockReturnValue(rectAt(650));

    scrollContainer.dispatchEvent(new Event("scroll"));
    await flushUi();

    const tocButtons = wrapper.findAll('[data-testid^="inline-toc-item-"]');
    expect(tocButtons.length).toBeGreaterThanOrEqual(3);
    const activeMid = tocButtons.find((btn) => btn.classes().includes("text-primary"));
    expect(activeMid?.text()).toContain("估值与风险");

    // TC-F7-01: scrolled within 24px of bottom -> switches to last item (#section-sources) even though its top is 650
    mockScrollTop = 1185; // 1185 + 800 = 1985 >= 2000 - 24 (1976)
    scrollContainer.dispatchEvent(new Event("scroll"));
    await flushUi();

    const sourcesTocBtn = wrapper.get('[data-testid="inline-toc-item-section-sources"]');
    expect(sourcesTocBtn.classes()).toContain("text-primary");
  });

  it("TC-F8-02 ~ TC-F8-05: home portfolio checkup button visibility, click payload without ticker, disabled state, and sanitization", async () => {
    setupMediaQueryMock();

    // TC-F8-02: empty portfolio hides button
    useBridgeClient({
      fetchImpl: createWorkbenchFetch({
        portfolio: {
          connectorId: "longport",
          connectorName: "Longbridge",
          connected: true,
          portfolioSupported: true,
          syncedAt: "2026-12-19T10:00:00Z",
          positions: [],
        },
      }),
      WebSocketImpl: StubSocket as unknown as WebSocketConstructor,
      autoReconnect: false,
    });
    const emptyApp = mount(App, { attachTo: document.body });
    mountedWrappers.push(emptyApp);
    await flushUi();
    expect(emptyApp.find('[data-testid="home-portfolio-checkup-btn"]').exists()).toBe(false);
    emptyApp.unmount();
    mountedWrappers.pop();
    resetBridgeClient();

    // TC-F8-04: engine unavailable disables checkup button with explicit title
    const portfolioWithPositions: PortfolioSnapshot = {
      connectorId: "longport",
      connectorName: "Longbridge",
      connected: true,
      portfolioSupported: true,
      syncedAt: "2026-12-19T10:00:00Z",
      totalMarketValue: 500000,
      cashBalance: 50000,
      currency: "USD",
      positions: [
        ...Array.from({ length: 7 }, (_, i) => ({
          symbol: `SYM${i + 1}`,
          name: `Company ${i + 1}`,
          quantity: 100 + i,
          costPrice: 100,
          lastPrice: 110 + i,
          marketValue: (100 + i) * (110 + i),
          currency: "USD",
          pnlPct: 10 + i,
          weightPct: 10,
        })),
        {
          symbol: "EVIL",
          name: "Bad <script>alert(1)</script>\u0007 Corp",
          quantity: 50,
          costPrice: 20,
          lastPrice: 25,
          marketValue: 1250,
          currency: "USD",
          pnlPct: 25,
          weightPct: 5,
        },
      ],
    };

    const blockedCreates: Array<Record<string, unknown>> = [];
    useBridgeClient({
      fetchImpl: createWorkbenchFetch({
        portfolio: portfolioWithPositions,
        agents: [{ id: "agy", name: "Antigravity", available: false, command: "agy" }],
        onCreateSession: (body) => blockedCreates.push(body),
      }),
      WebSocketImpl: StubSocket as unknown as WebSocketConstructor,
      autoReconnect: false,
    });
    const disabledApp = mount(App, { attachTo: document.body });
    mountedWrappers.push(disabledApp);
    await flushUi();

    const disabledBtn = disabledApp.get('[data-testid="home-portfolio-checkup-btn"]');
    expect(disabledBtn.attributes("disabled")).toBeDefined();
    expect(disabledBtn.attributes("title")).toBeTruthy();
    await disabledBtn.trigger("click");
    await flushUi();
    expect(blockedCreates).toEqual([]);
    disabledApp.unmount();
    mountedWrappers.pop();
    resetBridgeClient();

    // TC-F8-03 & TC-F8-05: ready engine submits portfolio-review with all 8 positions, sanitized names, and NO ticker field
    const createdPayloads: Array<Record<string, unknown>> = [];
    useBridgeClient({
      fetchImpl: createWorkbenchFetch({
        portfolio: portfolioWithPositions,
        onCreateSession: (body) => createdPayloads.push(body),
      }),
      WebSocketImpl: StubSocket as unknown as WebSocketConstructor,
      autoReconnect: false,
    });
    const readyApp = mount(App, { attachTo: document.body });
    mountedWrappers.push(readyApp);
    await flushUi();

    const readyBtn = readyApp.get('[data-testid="home-portfolio-checkup-btn"]');
    expect(readyBtn.attributes("disabled")).toBeUndefined();
    await readyBtn.trigger("click");
    await vi.waitFor(() => expect(createdPayloads.length).toBe(1));

    const payload = createdPayloads[0];
    expect(payload).toBeDefined();
    if (!payload) throw new Error("Expected session create payload");
    expect(payload.skillId).toBe("portfolio-review");
    expect(payload.mode).toBe("auto");
    expect("ticker" in payload).toBe(false);
    const prompt = String(payload.prompt ?? "");
    for (let i = 1; i <= 7; i += 1) {
      expect(prompt).toContain(`SYM${i}`);
    }
    expect(prompt).toContain("EVIL");
    expect(prompt).not.toContain("<script>");
    expect(prompt).not.toContain("\u0007");
  });
});

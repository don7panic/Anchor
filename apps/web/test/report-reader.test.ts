// @vitest-environment happy-dom
import type {
  DatasourceConfig,
  EvidenceRecord,
  PreflightResponse,
  ReportBundle,
  WorkbenchEvent,
} from "@anchor/shared";
import { WORKBENCH_SCHEMA_VERSION } from "@anchor/shared";
import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, nextTick, ref } from "vue";
import App from "../src/App.vue";
import CitationDrawer, { type CitationDisplayItem } from "../src/components/CitationDrawer.vue";
import DataSourceSettings from "../src/components/DataSourceSettings.vue";
import OnboardingWizard from "../src/components/OnboardingWizard.vue";
import RawTraceDrawer from "../src/components/RawTraceDrawer.vue";
import ReportReader from "../src/components/ReportReader.vue";
import StageTimeline from "../src/components/StageTimeline.vue";
import {
  type BridgeWebSocket,
  type WebSocketConstructor,
  resetBridgeClient,
  useBridgeClient,
} from "../src/composables/useBridgeClient.js";

function makeEvidence(overrides: Partial<EvidenceRecord>): EvidenceRecord {
  return {
    evidenceId: "ev_11111111",
    sessionId: "sess_web_1",
    kind: "data",
    source: "SEC EDGAR",
    title: "AAPL FY2025 10-K",
    url: "https://www.sec.gov/Archives/edgar/data/320193/aapl-10k.htm",
    asOf: "2026-12-19T09:00:00Z",
    summary: "Annual revenue grew to $400B with strong services margin.",
    rawPayload: { revenue: 400_000_000_000 },
    contentHash: "hash_1111",
    createdAt: "2026-12-19T09:00:00Z",
    ...overrides,
  };
}

function mountReportWithDrawer(bundle: ReportBundle) {
  const Host = defineComponent({
    components: { ReportReader, CitationDrawer },
    setup() {
      const open = ref(false);
      const selected = ref<CitationDisplayItem | null>(null);
      function onSelectCitation(payload: {
        source: CitationDisplayItem;
        evidence: EvidenceRecord | null;
      }) {
        selected.value = payload.evidence
          ? {
              ...payload.evidence,
              ...("n" in payload.source && typeof payload.source.n === "number"
                ? { n: payload.source.n }
                : {}),
            }
          : payload.source;
        open.value = true;
      }
      function onSelectUnused(evidence: EvidenceRecord) {
        selected.value = evidence;
        open.value = true;
      }
      return { bundle, open, selected, onSelectCitation, onSelectUnused };
    },
    template: `
      <div>
        <ReportReader
          :bundle="bundle"
          ticker="AAPL"
          agent-id="agy"
          @select-citation="onSelectCitation"
          @select-unused-evidence="onSelectUnused"
        />
        <CitationDrawer v-model:open="open" :citation="selected" />
      </div>
    `,
  });

  return mount(Host, { attachTo: document.body });
}

describe("ReportReader, CitationDrawer & Workbench Views", () => {
  const mountedWrappers: Array<{ unmount: () => void }> = [];

  afterEach(() => {
    while (mountedWrappers.length > 0) {
      mountedWrappers.pop()?.unmount();
    }
    resetBridgeClient();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("TC-WEB-02: renders clickable [1] citation badge, opens CitationDrawer, shows dangling alert and unused evidence", async () => {
    const citedEv = makeEvidence({
      evidenceId: "ev_11111111",
      source: "SEC EDGAR",
      title: "Apple 10-K Revenue Note",
      asOf: "2026-12-19T08:30:00Z",
      summary: "Services segment grew 14% YoY.",
      url: "https://www.sec.gov/Archives/edgar/data/320193/aapl-10k.htm",
    });
    const unusedEv = makeEvidence({
      evidenceId: "ev_22222222",
      source: "Yahoo Finance",
      title: "AAPL Peer Multiples",
      asOf: "2026-12-19T08:35:00Z",
      summary: "Forward P/E 28.5x.",
      url: "https://finance.yahoo.com/quote/AAPL",
    });

    const bundle: ReportBundle = {
      schemaVersion: 1,
      sessionId: "sess_tc_web_02",
      title: "AAPL Fundamental Analysis",
      markdown:
        "Apple services grew strongly [ev_11111111], while an unverified claim [ev_deadbeef] was also mentioned.",
      frozenEvidence: [citedEv, unusedEv],
      audit: {
        validCitations: ["ev_11111111"],
        missingCitations: ["ev_deadbeef"],
        unusedEvidenceIds: ["ev_22222222"],
      },
      generatedAt: "2026-12-19T09:00:00Z",
    };

    const wrapper = mountReportWithDrawer(bundle);
    mountedWrappers.push(wrapper);

    // Top missing citation alert & inline dangling warning both include ev_deadbeef
    const topAlert = wrapper.find('[data-testid="missing-citations-alert"]');
    expect(topAlert.exists()).toBe(true);
    expect(topAlert.text()).toContain("ev_deadbeef");

    const inlineAlert = wrapper.find('[data-testid="inline-missing-citation-ev_deadbeef"]');
    expect(inlineAlert.exists()).toBe(true);
    expect(inlineAlert.text()).toContain("ev_deadbeef");

    // Unused evidence panel shows ev_22222222 under 已收集未引用
    const unusedSection = wrapper.find('[data-testid="unused-evidence-section"]');
    expect(unusedSection.exists()).toBe(true);
    expect(unusedSection.text()).toContain("已收集未引用");
    const unusedItem = wrapper.find('[data-testid="unused-evidence-item-ev_22222222"]');
    expect(unusedItem.exists()).toBe(true);
    expect(unusedItem.text()).toContain("ev_22222222");

    // Click [1] badge inside report body -> opens CitationDrawer with metadata & safe link
    const badgeBtn = wrapper.find('[data-testid="citation-badge-1"]');
    expect(badgeBtn.exists()).toBe(true);
    expect(badgeBtn.text()).toBe("[1]");

    await badgeBtn.trigger("click");
    await nextTick();

    const drawer = document.body.querySelector('[data-testid="citation-drawer"]');
    expect(drawer).not.toBeNull();
    expect(drawer?.textContent).toContain("SEC EDGAR");
    expect(drawer?.textContent).toContain("2026-12-19T08:30:00Z");
    expect(drawer?.textContent).toContain("Services segment grew 14% YoY.");

    const safeLink = drawer?.querySelector<HTMLAnchorElement>('[data-testid="citation-safe-link"]');
    expect(safeLink).not.toBeNull();
    expect(safeLink?.getAttribute("href")).toBe(
      "https://www.sec.gov/Archives/edgar/data/320193/aapl-10k.htm",
    );
    expect(safeLink?.getAttribute("rel")).toBe("noopener noreferrer");

    // User-facing copy must not leak ACP/MCP protocol terminology
    const fullText = `${wrapper.text()} ${document.body.textContent ?? ""}`;
    expect(fullText).not.toMatch(/\bACP\b/i);
    expect(fullText).not.toMatch(/\bMCP\b/i);
  });

  it("renders multi-citation brackets [ev_aaaa1111, ev_bbbb2222] as independently clickable [1][2] buttons", () => {
    const ev1 = makeEvidence({ evidenceId: "ev_aaaa1111", title: "Evidence A" });
    const ev2 = makeEvidence({ evidenceId: "ev_bbbb2222", title: "Evidence B" });
    const bundle: ReportBundle = {
      schemaVersion: 1,
      markdown: "Combined valuation [ev_aaaa1111, ev_bbbb2222].",
      frozenEvidence: [ev1, ev2],
      audit: {
        validCitations: ["ev_aaaa1111", "ev_bbbb2222"],
        missingCitations: [],
        unusedEvidenceIds: [],
      },
    };

    const wrapper = mount(ReportReader, { props: { bundle } });
    mountedWrappers.push(wrapper);

    expect(wrapper.find('[data-testid="citation-badge-1"]').text()).toBe("[1]");
    expect(wrapper.find('[data-testid="citation-badge-2"]').text()).toBe("[2]");
  });

  it("TC-SEC-06: blocks XSS payloads in Markdown & frozenEvidence and downgrades javascript: URLs", async () => {
    const evilEv = makeEvidence({
      evidenceId: "ev_aaaaaaaa",
      title: "<svg onload=alert(4)>Malicious Title",
      summary: "<iframe src=evil></iframe>Clean summary text",
      source: 'SEC <script>alert("x")</script> EDGAR',
      url: "javascript:alert(5)",
    });
    const safeEv = makeEvidence({
      evidenceId: "ev_bbbbbbbb",
      title: "Valid SEC Filing",
      summary: "Legitimate filing summary",
      url: "https://www.sec.gov/Archives/edgar/data/320193/000032019325000001/aapl-10k.htm",
    });

    const bundle: ReportBundle = {
      schemaVersion: 1,
      sessionId: "sess_sec_06",
      title: "<script>alert(0)</script>Security Audit Report",
      markdown: [
        "Report text [ev_aaaaaaaa] and [ev_bbbbbbbb].",
        "<script>alert(1)</script>",
        "<img src=x onerror=alert(2)>",
        "[点击](javascript:alert(3))",
      ].join("\n\n"),
      frozenEvidence: [evilEv, safeEv],
      audit: {
        validCitations: ["ev_aaaaaaaa", "ev_bbbbbbbb"],
        missingCitations: [],
        unusedEvidenceIds: [],
      },
      generatedAt: "2026-12-19T09:10:00Z",
    };

    const wrapper = mountReportWithDrawer(bundle);
    mountedWrappers.push(wrapper);

    const reportHtmlLower = wrapper.html().toLowerCase();
    expect(reportHtmlLower).not.toContain("<script");
    expect(reportHtmlLower).not.toContain("onerror=");
    expect(reportHtmlLower).not.toContain("onload=");
    expect(reportHtmlLower).not.toContain("<iframe");
    expect(reportHtmlLower).not.toContain("javascript:");

    // Markdown malicious link is rendered without href
    const reportBody = wrapper.find('[data-testid="report-body"]');
    const inlineAnchor = Array.from(reportBody.element.querySelectorAll("a")).find(
      (a) => a.textContent === "点击",
    );
    expect(inlineAnchor).toBeDefined();
    expect(inlineAnchor?.getAttribute("href")).toBeNull();

    // Click [1] -> evilEv in CitationDrawer: no XSS & no clickable javascript: link
    await wrapper.find('[data-testid="citation-badge-1"]').trigger("click");
    await nextTick();

    const drawerEl = document.body.querySelector('[data-testid="citation-drawer"]');
    expect(drawerEl).not.toBeNull();
    const drawerHtmlLower = (drawerEl?.innerHTML ?? "").toLowerCase();
    expect(drawerHtmlLower).not.toContain("<script");
    expect(drawerHtmlLower).not.toContain("onerror=");
    expect(drawerHtmlLower).not.toContain("onload=");
    expect(drawerHtmlLower).not.toContain("<iframe");
    expect(drawerHtmlLower).not.toContain("javascript:");
    expect(drawerEl?.textContent).toContain("Clean summary text");
    expect(drawerEl?.querySelector('[data-testid="citation-safe-link"]')).toBeNull();
    expect(drawerEl?.querySelector('[data-testid="citation-unsafe-url"]')).not.toBeNull();

    // Click [2] -> safeEv in CitationDrawer: retains https: link with rel="noopener noreferrer"
    await wrapper.find('[data-testid="citation-badge-2"]').trigger("click");
    await nextTick();

    const safeLink = document.body.querySelector<HTMLAnchorElement>(
      '[data-testid="citation-safe-link"]',
    );
    expect(safeLink).not.toBeNull();
    expect(safeLink?.getAttribute("href")).toBe(
      "https://www.sec.gov/Archives/edgar/data/320193/000032019325000001/aapl-10k.htm",
    );
    expect(safeLink?.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("triggers HTML, Markdown, and PDF export actions from ReportReader", async () => {
    const createObjectURL = vi.fn(() => "blob:report-reader-test");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL,
      revokeObjectURL,
    });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {});

    const bundle: ReportBundle = {
      schemaVersion: 1,
      markdown: "Summary [ev_11111111].",
      frozenEvidence: [makeEvidence({ evidenceId: "ev_11111111" })],
      audit: {
        validCitations: ["ev_11111111"],
        missingCitations: [],
        unusedEvidenceIds: [],
      },
    };

    const wrapper = mount(ReportReader, { props: { bundle, ticker: "AAPL" } });
    mountedWrappers.push(wrapper);

    await wrapper.find('[data-testid="export-html-btn"]').trigger("click");
    await wrapper.find('[data-testid="export-markdown-btn"]').trigger("click");
    await wrapper.find('[data-testid="export-pdf-btn"]').trigger("click");

    expect(createObjectURL).toHaveBeenCalledTimes(2);
    expect(clickSpy).toHaveBeenCalledTimes(2);
    expect(printSpy).toHaveBeenCalledTimes(1);
  });

  it("StageTimeline, RawTraceDrawer, OnboardingWizard, and DataSourceSettings render structured state without protocol jargon", async () => {
    const events: WorkbenchEvent[] = [
      {
        seq: 1,
        sessionId: "sess_1",
        timestamp: "2026-12-19T09:00:00Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.called",
        toolName: "yahoo_quote",
        callId: "c1",
        source: "Yahoo Finance",
        status: "succeeded",
        durationMs: 42,
        evidenceId: "ev_11111111",
      },
      {
        seq: 2,
        sessionId: "sess_1",
        timestamp: "2026-12-19T09:00:01Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.denied",
        toolName: "bash",
        reason: "Native shell execution is blocked by default-deny policy",
      },
    ];

    const timeline = mount(StageTimeline, {
      props: {
        events,
        sessionStatus: "PAUSED_QUOTA",
        runError: {
          errorCode: "ENGINE_QUOTA_OR_AUTH",
          message: "Rate limit exceeded",
          guidance: "Switch to codex",
          timestamp: "2026-12-19T09:00:02Z",
        },
      },
    });
    mountedWrappers.push(timeline);

    expect(timeline.find('[data-testid="verified-tool-badge"]').exists()).toBe(true);
    expect(timeline.find('[data-testid="tool-denied-alert-2"]').text()).toContain("bash");
    expect(timeline.find('[data-testid="timeline-quota-alert"]').exists()).toBe(true);
    expect(timeline.text()).not.toMatch(/\bACP\b|\bMCP\b/i);

    const trace = mount(RawTraceDrawer, {
      props: {
        rawTrace: "raw stream text",
        events,
      },
    });
    mountedWrappers.push(trace);
    // Default collapsed: raw-trace-text is not visible in DOM initially
    expect(trace.find('[data-testid="raw-trace-text"]').exists()).toBe(false);
    await trace.find('[data-testid="raw-trace-toggle"]').trigger("click");
    expect(trace.find('[data-testid="raw-trace-text"]').text()).toContain("raw stream text");
    expect(trace.text()).not.toMatch(/\bACP\b|\bMCP\b/i);

    const preflight: PreflightResponse = {
      agents: [
        { id: "agy", name: "agy", available: true, command: "agy" },
        { id: "codex", name: "codex", available: false, command: "codex" },
      ],
      datasources: {
        yahoo: true,
        secEdgar: { configured: false, userAgentSet: false },
        longport: { configured: false },
      },
    };

    const onboarding = mount(OnboardingWizard, {
      props: { open: true, preflight },
      attachTo: document.body,
    });
    mountedWrappers.push(onboarding);
    await nextTick();
    const onboardingEl = document.body.querySelector('[data-testid="onboarding-wizard"]');
    expect(onboardingEl).not.toBeNull();
    expect(onboardingEl?.querySelector('[data-testid="onboarding-sec-ua-hint"]')).not.toBeNull();
    expect(
      onboardingEl?.querySelector('[data-testid="onboarding-agent-status-agy"]')?.textContent,
    ).toBe("就绪");
    expect(onboardingEl?.textContent ?? "").not.toMatch(/\bACP\b|\bMCP\b/i);

    const dsConfig: DatasourceConfig = {
      yahoo: { enabled: true },
      secEdgar: { configured: true, userAgentSet: true, masked: "****" },
      longport: {
        enabled: true,
        configured: true,
        masked: "****",
        readOnlyAllowlist: ["longport_quote"],
      },
    };

    const dsSettings = mount(DataSourceSettings, {
      props: { open: true, datasources: dsConfig },
      attachTo: document.body,
    });
    mountedWrappers.push(dsSettings);
    await nextTick();
    const dsEl = document.body.querySelector('[data-testid="datasource-settings"]');
    expect(dsEl).not.toBeNull();
    expect(dsEl?.textContent).toContain("configured (****)");
    expect(dsEl?.textContent).toContain("仅只读行情白名单、物理屏蔽下单工具");
    expect(dsEl?.textContent ?? "").not.toMatch(/\bACP\b|\bMCP\b/i);
  });

  it("App.vue creates a research session and supports one-click engine switch resume on quota pause", async () => {
    class StubSocket implements BridgeWebSocket {
      readyState = 1;
      send(): void {}
      close(): void {}
    }

    const requests: Array<{ url: string; method: string; body?: string }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const bodyText = typeof init?.body === "string" ? init.body : undefined;
      requests.push({ url, method, ...(bodyText !== undefined ? { body: bodyText } : {}) });

      if (url.endsWith("/api/preflight")) {
        return new Response(
          JSON.stringify({
            agents: [
              { id: "agy", name: "agy", available: true, command: "agy" },
              { id: "codex", name: "codex", available: true, command: "codex" },
            ],
            datasources: {
              yahoo: true,
              secEdgar: { configured: false, userAgentSet: false },
              longport: { configured: false },
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/datasources")) {
        return new Response(
          JSON.stringify({
            yahoo: { enabled: true },
            secEdgar: { configured: false, userAgentSet: false, masked: "" },
            longport: { enabled: false, configured: false, masked: "" },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/sessions") && method === "GET") {
        return new Response(JSON.stringify({ sessions: [] }), { status: 200 });
      }
      if (url.endsWith("/api/sessions") && method === "POST") {
        return new Response(
          JSON.stringify({
            session: {
              id: "sess_app_1",
              title: "AAPL Valuation",
              ticker: "AAPL",
              status: "RUNNING",
              preferredAgent: "agy",
              createdAt: "2026-12-19T10:00:00Z",
              updatedAt: "2026-12-19T10:00:00Z",
            },
          }),
          { status: 201 },
        );
      }
      if (url.endsWith("/api/sessions/sess_app_1/resume") && method === "POST") {
        return new Response(
          JSON.stringify({
            session: {
              id: "sess_app_1",
              title: "AAPL Valuation",
              ticker: "AAPL",
              status: "RUNNING",
              preferredAgent: "codex",
              createdAt: "2026-12-19T10:00:00Z",
              updatedAt: "2026-12-19T10:01:00Z",
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
    });

    const client = useBridgeClient({
      fetchImpl,
      WebSocketImpl: StubSocket as unknown as WebSocketConstructor,
      autoReconnect: false,
    });

    const wrapper = mount(App, { attachTo: document.body });
    mountedWrappers.push(wrapper);

    await nextTick();
    await new Promise((r) => setTimeout(r, 10));
    await nextTick();

    // State 1 (Home): Onboarding sheet is NOT occupying main canvas; no empty report/timeline cards
    expect(wrapper.find('[data-testid="research-home"]').exists()).toBe(true);
    expect(document.body.querySelector('[data-testid="onboarding-wizard"]')).toBeNull();
    expect(wrapper.find('[data-testid="report-empty-state"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="stage-timeline"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="raw-trace-drawer"]').exists()).toBe(false);
    expect(wrapper.text()).not.toMatch(/\bACP\b|\bMCP\b/i);

    // Quick example auto-fills prompt, ticker, and skill
    await wrapper.find('[data-testid="quick-example-1"]').trigger("click");
    expect(
      (wrapper.find('[data-testid="research-prompt-input"]').element as HTMLTextAreaElement).value,
    ).toContain("NVDA");
    expect(
      (wrapper.find('[data-testid="research-ticker-input"]').element as HTMLInputElement).value,
    ).toBe("NVDA");
    expect(
      (wrapper.find('[data-testid="research-skill-select"]').element as HTMLSelectElement).value,
    ).toBe("company-snapshot");

    // Fill custom research request and submit -> transitions to State 2 (Researching)
    await wrapper
      .find('[data-testid="research-prompt-input"]')
      .setValue("对 AAPL 做一次完整基本面与估值分析");
    await wrapper.find('[data-testid="research-ticker-input"]').setValue("aapl");
    await wrapper.find('[data-testid="research-skill-select"]').setValue("equity-full-analysis");
    await wrapper.find('[data-testid="new-research-form"]').trigger("submit");
    await nextTick();
    await new Promise((r) => setTimeout(r, 10));
    await nextTick();

    const createReq = requests.find((r) => r.url.endsWith("/api/sessions") && r.method === "POST");
    expect(createReq).toBeDefined();
    expect(JSON.parse(createReq?.body ?? "{}")).toMatchObject({
      prompt: "对 AAPL 做一次完整基本面与估值分析",
      ticker: "AAPL",
      agentId: "agy",
      skillId: "equity-full-analysis",
    });

    expect(wrapper.find('[data-testid="researching-view"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="research-home"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="stage-timeline"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="raw-trace-drawer"]').exists()).toBe(true);

    // Simulate tool.denied + quota pause event
    client.ingestEvents([
      {
        seq: 1,
        sessionId: "sess_app_1",
        timestamp: "2026-12-19T10:00:25Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.denied",
        toolName: "bash",
        reason: "Native shell blocked",
      },
      {
        seq: 2,
        sessionId: "sess_app_1",
        timestamp: "2026-12-19T10:00:30Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "run.failed",
        errorCode: "ENGINE_QUOTA_OR_AUTH",
        message: "Subscription rolling quota reached",
        recoverable: true,
      },
      {
        seq: 3,
        sessionId: "sess_app_1",
        timestamp: "2026-12-19T10:00:31Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "session.state",
        status: "PAUSED_QUOTA",
      },
    ]);
    await nextTick();

    const resumeBtn = wrapper.find('[data-testid="resume-switch-agent-btn"]');
    expect(resumeBtn.exists()).toBe(true);
    expect(resumeBtn.text()).toContain("codex");

    await resumeBtn.trigger("click");
    await nextTick();
    await new Promise((r) => setTimeout(r, 10));

    const resumeReq = requests.find((r) => r.url.endsWith("/api/sessions/sess_app_1/resume"));
    expect(resumeReq).toBeDefined();
    expect(JSON.parse(resumeReq?.body ?? "{}")).toEqual({ agentId: "codex" });

    // Simulate completion -> transitions to State 3 (Report Reader)
    client.ingestEvents([
      {
        seq: 4,
        sessionId: "sess_app_1",
        timestamp: "2026-12-19T10:01:30Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "run.completed",
        bundle: {
          schemaVersion: 1,
          sessionId: "sess_app_1",
          title: "AAPL Valuation Report",
          markdown: "AAPL revenue is strong [ev_11111111].",
          frozenEvidence: [makeEvidence({ evidenceId: "ev_11111111", sessionId: "sess_app_1" })],
          audit: {
            validCitations: ["ev_11111111"],
            missingCitations: [],
            unusedEvidenceIds: [],
          },
          generatedAt: "2026-12-19T10:01:30Z",
        },
      },
    ]);
    await nextTick();

    expect(wrapper.find('[data-testid="report-view"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="report-reader"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="citation-audit-badge"]').text()).toContain(
      "全部 1 处引用已核验",
    );
    expect(wrapper.find('[data-testid="report-denied-badge"]').text()).toContain("已拦截 1 次");

    // Click process drawer button -> opens Process & Evidence Sheet
    await wrapper.find('[data-testid="open-process-drawer-btn"]').trigger("click");
    await nextTick();
    const processDrawer = document.body.querySelector('[data-testid="process-evidence-drawer"]');
    expect(processDrawer).not.toBeNull();
    expect(processDrawer?.textContent).toContain("bash");

    // Clicking "+ 新建研究" resets back to State 1 (Home)
    await wrapper.find('[data-testid="new-research-btn"]').trigger("click");
    await nextTick();
    expect(wrapper.find('[data-testid="research-home"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="report-view"]').exists()).toBe(false);
  });

  it("App.vue displays clear 401 bootstrap guidance on Home when unauthenticated", async () => {
    class StubSocket implements BridgeWebSocket {
      readyState = 1;
      send(): void {}
      close(): void {}
    }

    const fetchImpl = vi.fn(async () => {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
    });

    useBridgeClient({
      fetchImpl,
      WebSocketImpl: StubSocket as unknown as WebSocketConstructor,
      autoReconnect: false,
    });

    const wrapper = mount(App, { attachTo: document.body });
    mountedWrappers.push(wrapper);

    await nextTick();
    await new Promise((r) => setTimeout(r, 10));
    await nextTick();

    expect(wrapper.find('[data-testid="research-home"]').exists()).toBe(true);
    const authBanner = wrapper.find('[data-testid="auth-required-banner"]');
    expect(authBanner.exists()).toBe(true);
    expect(authBanner.text()).toContain("专属链接");
    expect(wrapper.find('[data-testid="retry-auth-btn"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="api-error-alert"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="env-status-pill"]').text()).toContain("未安全连接");
    expect(wrapper.text()).not.toMatch(/\bACP\b|\bMCP\b/i);
  });
});

// @vitest-environment happy-dom
import type {
  EvidenceRecord,
  ModelCatalog,
  ReportBundle,
  SessionTurn,
  WorkbenchEvent,
} from "@anchor/shared";
import { WORKBENCH_SCHEMA_VERSION } from "@anchor/shared";
import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, nextTick, ref } from "vue";
import App from "../src/App.vue";
import CitationDrawer, { type CitationDisplayItem } from "../src/components/CitationDrawer.vue";
import ConversationTurn from "../src/components/ConversationTurn.vue";
import ExecutiveVerdictCard from "../src/components/ExecutiveVerdictCard.vue";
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
    source: "Longbridge",
    title: "AAPL FY2025 10-K",
    url: "https://www.longbridge.cn/quote/AAPL.US",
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

  it("opens the audited RSI metric citation with its formatted value and original observation date", async () => {
    const data = makeEvidence({});
    const rsi = makeEvidence({
      evidenceId: "ev_22222222",
      kind: "compute",
      source: "quant:indicators",
      title: "Technical Indicators (AAPL)",
      asOf: "2026-12-20T17:30:21.490Z",
      rawPayload: {
        from: "2026-10-01",
        to: "2026-12-18",
        results: [
          {
            name: "rsi",
            periods: [14],
            lines: [{ column: "rsi_14", latest: { value: 45.17463878739888, date: "2026-12-18" } }],
          },
        ],
      },
    });
    const bundle: ReportBundle = {
      schemaVersion: 1,
      sessionId: data.sessionId,
      markdown: "Technical analysis [ev_11111111] [ev_22222222]",
      frozenEvidence: [data, rsi],
      audit: {
        validCitations: [data.evidenceId, rsi.evidenceId],
        missingCitations: [],
        unusedEvidenceIds: [],
      },
      researchOverview: {
        version: 1,
        analyses: [
          {
            dimension: "technical",
            summary: "RSI observation",
            evidenceIds: [rsi.evidenceId],
            metrics: [
              {
                label: "rsi_14",
                value: 45.17463878739888,
                unit: "pure",
                asOf: rsi.asOf,
                evidenceId: rsi.evidenceId,
              },
            ],
          },
        ],
      },
    };
    const wrapper = mountReportWithDrawer(bundle);
    mountedWrappers.push(wrapper);
    const analysis = wrapper.get('[data-testid="analysis-technical"]');
    await analysis.get("button").trigger("click");
    const metric = analysis.get('[data-testid="analysis-metric"]');
    expect(metric.text()).toContain("rsi_14");
    expect(metric.text()).toContain("45.17");
    await metric.get('[data-testid="overview-reference-2"]').trigger("click");
    await nextTick();
    const drawer = document.body.querySelector('[data-testid="citation-drawer"]');
    expect(drawer?.querySelector('[data-testid="citation-evidence-id"]')?.textContent).toContain(
      rsi.evidenceId,
    );
    expect(drawer?.querySelector('[data-testid="citation-as-of"]')?.textContent).toContain(
      rsi.asOf,
    );
    const values = drawer?.querySelector('[data-testid="citation-values"]');
    expect(values?.textContent).toContain("rsi_1445.17");
    expect(values?.textContent).toContain("rsi_14 观测日期2026-12-18");
    expect(values?.querySelector('dd[title="45.17463878739888"]')?.textContent).toBe("45.17");
  });

  it("does not present empty historical evidence as a valid report", () => {
    const wrapper = mount(ReportReader, {
      props: {
        bundle: {
          schemaVersion: 1,
          sessionId: "legacy",
          title: "Legacy",
          markdown: "Historical answer",
          frozenEvidence: [],
          audit: { validCitations: [], missingCitations: [], unusedEvidenceIds: [] },
          generatedAt: "2026-12-19T10:00:00Z",
        },
      },
    });
    mountedWrappers.push(wrapper);
    expect(wrapper.text()).toContain("历史证据不足 · 非有效研究");
    expect(wrapper.text()).toContain("暂无已收集证据");
    expect(wrapper.text()).not.toContain("全部已收集证据均已在正文中引用");
  });

  it("R05 groups frozen evidence by kind without renumbering or adding unused records", async () => {
    const evidence = [
      makeEvidence({ evidenceId: "ev_11111111", kind: "data" }),
      makeEvidence({ evidenceId: "ev_22222222", kind: "compute", source: "quant:risk" }),
      makeEvidence({ evidenceId: "ev_33333333", kind: "agent_report", source: "specialist:risk" }),
      makeEvidence({ evidenceId: "ev_44444444", kind: "data_gap", source: "Longbridge" }),
      makeEvidence({ evidenceId: "ev_55555555", kind: "data" }),
    ];
    const wrapper = mountReportWithDrawer({
      schemaVersion: 1,
      sessionId: "sess_web_1",
      title: "Sources",
      markdown: "[ev_44444444] [ev_22222222] [ev_11111111] [ev_33333333] [ev_22222222]",
      frozenEvidence: evidence,
      audit: {
        validCitations: ["ev_44444444", "ev_22222222", "ev_11111111", "ev_33333333"],
        missingCitations: [],
        unusedEvidenceIds: ["ev_55555555"],
      },
      generatedAt: "2026-12-19T10:00:00Z",
    });
    mountedWrappers.push(wrapper);
    for (const [kind, number] of [
      ["data", 3],
      ["compute", 2],
      ["agent_report", 4],
      ["data_gap", 1],
    ]) {
      const group = wrapper.get(`[data-testid="source-group-${kind}"]`);
      expect(group.findAll("button")).toHaveLength(1);
      expect(group.get("button").text()).toContain(`[${number}]`);
    }
    expect(document.body.querySelector('[data-testid="citation-drawer"]')).toBeNull();
    await wrapper.get('[data-testid="cited-source-item-4"] button').trigger("click");
    const drawer = document.body.querySelector('[data-testid="citation-drawer"]');
    expect(drawer?.textContent).toContain("ev_33333333");
    expect(drawer?.textContent).toContain("专家报告");
    expect(drawer?.textContent).toContain("风险评估专家");
    expect(drawer?.textContent).not.toContain("specialist:risk");
  });

  it("TC-WEB-02: renders clickable [1] citation badge, opens CitationDrawer, shows dangling alert and unused evidence", async () => {
    const citedEv = makeEvidence({
      evidenceId: "ev_11111111",
      source: "Longbridge",
      title: "Apple 10-K Revenue Note",
      asOf: "2026-12-19T08:30:00Z",
      summary: "Services segment grew 14% YoY.",
      url: "https://www.longbridge.cn/quote/AAPL.US",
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
    expect(unusedItem.text()).toContain("AAPL Peer Multiples");

    // Click [1] badge inside report body -> opens CitationDrawer with metadata & safe link
    const badgeBtn = wrapper.find('[data-testid="citation-badge-1"]');
    expect(badgeBtn.exists()).toBe(true);
    expect(badgeBtn.text()).toBe("[1]");

    await badgeBtn.trigger("click");
    await nextTick();

    const drawer = document.body.querySelector('[data-testid="citation-drawer"]');
    expect(drawer).not.toBeNull();
    expect(drawer?.textContent).toContain("Longbridge");
    expect(drawer?.textContent).toContain("2026-12-19T08:30:00Z");
    expect(drawer?.textContent).toContain("Services segment grew 14% YoY.");

    const safeLink = drawer?.querySelector<HTMLAnchorElement>('[data-testid="citation-safe-link"]');
    expect(safeLink).not.toBeNull();
    expect(safeLink?.getAttribute("href")).toBe("https://www.longbridge.cn/quote/AAPL.US");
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
      markdown:
        "Combined valuation [ev_aaaa1111, ev_bbbb2222; ev_aaaa1111, ev_bbbb2222]. Repeated separately [ev_aaaa1111].",
      frozenEvidence: [ev1, ev2],
      audit: {
        validCitations: ["ev_aaaa1111", "ev_bbbb2222"],
        missingCitations: [],
        unusedEvidenceIds: [],
      },
    };

    const wrapper = mount(ReportReader, { props: { bundle } });
    mountedWrappers.push(wrapper);

    const first = wrapper.findAll('[data-testid="citation-badge-1"]');
    const second = wrapper.findAll('[data-testid="citation-badge-2"]');
    expect(first.map((badge) => badge.text())).toEqual(["[1]", "[1]"]);
    expect(second.map((badge) => badge.text())).toEqual(["[2]"]);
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
    // Rejected Markdown destinations remain inert text under the strict parser policy.
    const reportBody = wrapper.find('[data-testid="report-body"]');
    expect(reportBody.text()).toContain("点击");
    expect(reportBody.find("a[href], img[src]").exists()).toBe(false);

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

    const wrapper = mount(ReportReader, {
      props: { bundle, ticker: "AAPL" },
      attachTo: document.body,
    });
    mountedWrappers.push(wrapper);

    expect(wrapper.find('[data-testid="export-html-btn"]').exists()).toBe(false);
    await wrapper.get('[data-testid="export-menu-btn"]').trigger("click");
    await wrapper.get('[data-testid="export-html-btn"]').trigger("click");
    expect(wrapper.find('[data-testid="export-menu"]').exists()).toBe(false);

    await wrapper.get('[data-testid="export-menu-btn"]').trigger("click");
    await wrapper.get('[data-testid="export-markdown-btn"]').trigger("click");
    expect(wrapper.find('[data-testid="export-menu"]').exists()).toBe(false);

    await wrapper.get('[data-testid="export-menu-btn"]').trigger("click");
    await wrapper.get('[data-testid="export-pdf-btn"]').trigger("click");
    expect(wrapper.find('[data-testid="export-menu"]').exists()).toBe(false);

    expect(createObjectURL).toHaveBeenCalledTimes(2);
    expect(clickSpy).toHaveBeenCalledTimes(2);
    expect(printSpy).toHaveBeenCalledTimes(1);
  });

  it("closes export dropdown on Escape and outside click, and renders toolbar in bottom footer", async () => {
    const bundle: ReportBundle = {
      schemaVersion: 1,
      title: "AAPL 研究分析",
      markdown: "Summary [ev_11111111].",
      frozenEvidence: [makeEvidence({ evidenceId: "ev_11111111" })],
      generatedAt: "2026-12-29T15:35:00Z",
      audit: {
        validCitations: ["ev_11111111"],
        missingCitations: [],
        unusedEvidenceIds: [],
      },
    };

    const wrapper = mount(ReportReader, {
      props: { bundle, ticker: "AAPL", agentId: "codex" },
      attachTo: document.body,
    });
    mountedWrappers.push(wrapper);

    const header = wrapper.get("header");
    expect(header.classes()).toContain("hidden");
    expect(header.classes()).toContain("print:block");
    expect(wrapper.get("footer[data-testid='report-toolbar']").text()).toContain("Codex");

    const menuBtn = wrapper.get('[data-testid="export-menu-btn"]');
    await menuBtn.trigger("click");
    expect(menuBtn.attributes("aria-expanded")).toBe("true");
    expect(wrapper.find('[data-testid="export-menu"]').exists()).toBe(true);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await wrapper.vm.$nextTick();
    expect(menuBtn.attributes("aria-expanded")).toBe("false");
    expect(wrapper.find('[data-testid="export-menu"]').exists()).toBe(false);
    expect(document.activeElement).toBe(menuBtn.element);

    await menuBtn.trigger("click");
    expect(wrapper.find('[data-testid="export-menu"]').exists()).toBe(true);
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-testid="export-menu"]').exists()).toBe(false);

    // Without generatedAt, footer and print header must not render a leading middle dot before agent name
    const { generatedAt: _omitted, ...bundleWithoutTime } = bundle;
    const noTimeWrapper = mount(ReportReader, {
      props: { bundle: bundleWithoutTime, ticker: "AAPL", agentId: "codex" },
    });
    mountedWrappers.push(noTimeWrapper);
    expect(noTimeWrapper.get("footer[data-testid='report-toolbar']").text()).not.toContain(
      "· Codex",
    );
    expect(noTimeWrapper.get("footer[data-testid='report-toolbar']").text()).toContain("Codex");
  });

  it("StageTimeline and RawTraceDrawer render structured state without protocol jargon", async () => {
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
    expect(timeline.find('[data-testid="tool-denied-alert-2"]').text()).not.toContain("bash");
    await timeline.setProps({ trace: true });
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
      if (url === "/auth/session") return new Response(null, { status: 204 });
      const method = init?.method ?? "GET";
      const bodyText = typeof init?.body === "string" ? init.body : undefined;
      requests.push({ url, method, ...(bodyText !== undefined ? { body: bodyText } : {}) });

      if (url.endsWith("/api/research-preference")) return new Response(bodyText, { status: 200 });
      if (url.endsWith("/api/preflight")) {
        return new Response(
          JSON.stringify({
            preference: { agentId: "agy" },
            agents: [
              { id: "agy", name: "agy", available: true, command: "agy" },
              { id: "codex", name: "codex", available: true, command: "codex" },
            ],
            datasources: {
              yahoo: true,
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
    expect(wrapper.find('[data-testid="raw-trace-drawer"]').exists()).toBe(false);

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
    expect(wrapper.find('[data-testid="citation-audit-badge"]').text()).toContain("1 条引用已匹配");
    expect(wrapper.find('[data-testid="report-denied-badge"]').text()).toContain("已拦截 1 次");

    // Sticky conversation header exposes quick report actions (Copy / Export menu / Trace)
    const convHeader = wrapper.get('[data-testid="conversation-header"]');
    expect(convHeader.find('[data-testid="header-copy-btn"]').exists()).toBe(true);
    const headerExportBtn = convHeader.get('[data-testid="header-export-menu-btn"]');
    await headerExportBtn.trigger("click");
    await nextTick();
    expect(headerExportBtn.attributes("aria-expanded")).toBe("true");
    expect(convHeader.find('[data-testid="header-export-menu"]').exists()).toBe(true);
    expect(convHeader.find('[data-testid="header-export-html-btn"]').exists()).toBe(true);
    expect(convHeader.find('[data-testid="header-export-markdown-btn"]').exists()).toBe(true);
    expect(convHeader.find('[data-testid="header-export-pdf-btn"]').exists()).toBe(true);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await nextTick();
    expect(headerExportBtn.attributes("aria-expanded")).toBe("false");
    expect(convHeader.find('[data-testid="header-export-menu"]').exists()).toBe(false);
    expect(document.activeElement).toBe(headerExportBtn.element);

    // Outside pointerdown closes header export menu
    await headerExportBtn.trigger("click");
    await nextTick();
    expect(convHeader.find('[data-testid="header-export-menu"]').exists()).toBe(true);
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await nextTick();
    expect(convHeader.find('[data-testid="header-export-menu"]').exists()).toBe(false);

    // Click header Trace button -> opens Process & Evidence Sheet
    await convHeader.get('[data-testid="header-trace-btn"]').trigger("click");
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

  it("App.vue displays offline retry on Home when the local service is unavailable", async () => {
    class StubSocket implements BridgeWebSocket {
      readyState = 1;
      send(): void {}
      close(): void {}
    }

    const fetchImpl = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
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
    const authBanner = wrapper.find('[data-testid="connection-error-banner"]');
    expect(authBanner.exists()).toBe(true);
    expect(authBanner.text()).toContain("确认 Anchor 正在运行");
    expect(wrapper.find('[data-testid="retry-connection-btn"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="api-error-alert"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="env-status-pill"]').text()).toContain("本地连接异常");
    expect(wrapper.text()).not.toMatch(/\bACP\b|\bMCP\b/i);
  });

  it("App.vue header PDF export expands both structured panels during print and hides export menu in plan mode", async () => {
    class StubSocket implements BridgeWebSocket {
      readyState = 1;
      send(): void {}
      close(): void {}
    }

    const structuredBundle: ReportBundle = {
      schemaVersion: 1,
      sessionId: "sess_print_1",
      title: "AAPL 深度研报",
      markdown: "## 完整正文\nAAPL 营收稳健 [ev_11111111]。",
      frozenEvidence: [makeEvidence({ evidenceId: "ev_11111111", sessionId: "sess_print_1" })],
      audit: {
        validCitations: ["ev_11111111"],
        missingCitations: [],
        unusedEvidenceIds: [],
      },
      researchOverview: {
        version: 1,
        verdict: {
          rating: "hold",
          summary: "服务业务稳健扩张",
          evidenceIds: ["ev_11111111"],
          theses: [{ text: "服务收入增速稳健", evidenceIds: ["ev_11111111"] }],
          risks: [{ text: "估值回调风险", evidenceIds: ["ev_11111111"] }],
          thesisKillers: [{ text: "增速显著放缓", evidenceIds: ["ev_11111111"] }],
        },
      },
      generatedAt: "2026-12-30T10:00:00Z",
    };

    const sessionRecord = {
      id: "sess_print_1",
      title: "AAPL 深度研报",
      ticker: "AAPL",
      preferredAgent: "codex" as const,
      status: "COMPLETED" as const,
      createdAt: "2026-12-30T09:50:00Z",
      updatedAt: "2026-12-30T10:00:00Z",
    };

    const autoTurn = {
      id: "turn_auto_1",
      sessionId: "sess_print_1",
      turnIndex: 1,
      prompt: "分析 AAPL 基本面",
      mode: "auto" as const,
      agentId: "codex" as const,
      skillId: null,
      status: "COMPLETED" as const,
      report: structuredBundle,
      createdAt: "2026-12-30T09:50:00Z",
      completedAt: "2026-12-30T10:00:00Z",
    };

    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/auth/session")) return new Response(null, { status: 204 });
      if (url.endsWith("/api/preflight")) {
        return new Response(
          JSON.stringify({
            agents: [{ id: "codex", name: "Codex", available: true, enabled: true }],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/datasources")) {
        return new Response(
          JSON.stringify({
            datasources: {
              longbridge: { configured: false, enabled: false },
              sec: { configured: false },
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/settings/preference")) {
        return new Response(JSON.stringify({ preference: { agentId: "codex" } }), { status: 200 });
      }
      if (url.endsWith("/api/sessions")) {
        return new Response(JSON.stringify({ sessions: [sessionRecord] }), { status: 200 });
      }
      if (url.endsWith("/api/sessions/sess_print_1")) {
        return new Response(
          JSON.stringify({
            session: sessionRecord,
            events: [],
            evidence: structuredBundle.frozenEvidence,
            report: structuredBundle,
            turns: [autoTurn],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    const client = useBridgeClient({
      fetchImpl,
      WebSocketImpl: StubSocket as unknown as WebSocketConstructor,
      autoReconnect: false,
    });

    const wrapper = mount(App, { attachTo: document.body });
    mountedWrappers.push(wrapper);

    await nextTick();
    await client.loadSession("sess_print_1");
    await nextTick();

    // Historical structured report opens on overview tab -> full report panel is not mounted
    expect(wrapper.find('[data-testid="report-panel-overview"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="report-panel-full"]').exists()).toBe(false);

    let panelsDuringPrint: { overview: boolean; full: boolean } | null = null;
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {
      panelsDuringPrint = {
        overview: wrapper.find('[data-testid="report-panel-overview"]').exists(),
        full: wrapper.find('[data-testid="report-panel-full"]').exists(),
      };
    });

    const convHeader = wrapper.get('[data-testid="conversation-header"]');
    await convHeader.get('[data-testid="header-export-menu-btn"]').trigger("click");
    await nextTick();
    await convHeader.get('[data-testid="header-export-pdf-btn"]').trigger("click");
    await nextTick();

    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(panelsDuringPrint).toEqual({ overview: true, full: true });
    // After printing completes, single-panel tab state is restored
    expect(wrapper.find('[data-testid="report-panel-overview"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="report-panel-full"]').exists()).toBe(false);

    // Plan mode hides header-export-menu-btn while retaining Copy and Trace
    client.turns.value = [{ ...autoTurn, id: "turn_plan_1", mode: "plan" }];
    await nextTick();
    expect(convHeader.find('[data-testid="header-copy-btn"]').exists()).toBe(true);
    expect(convHeader.find('[data-testid="header-export-menu-btn"]').exists()).toBe(false);
    expect(convHeader.find('[data-testid="header-trace-btn"]').exists()).toBe(true);
  });

  it("TC-F2-01: ExecutiveVerdictCard aligns rating, position, and confidence from the top with items-start", () => {
    const wrapper = mount(ExecutiveVerdictCard, {
      props: {
        verdict: {
          rating: "buy",
          positionPct: 12,
          confidence: 78,
          summary: "核心增长逻辑稳固",
          evidenceIds: [],
          theses: [],
          risks: [],
          thesisKillers: [],
        },
        sources: [],
      },
    });
    mountedWrappers.push(wrapper);

    const rating = wrapper.get('[data-testid="verdict-rating"]');
    const position = wrapper.get('[data-testid="verdict-position"]');
    const confidence = wrapper.get('[data-testid="verdict-confidence"]');
    expect(rating.text()).toBe("买入");
    expect(position.text()).toBe("12%");
    expect(confidence.text()).toBe("78%");

    const metricsRow = rating.element.parentElement?.parentElement;
    expect(metricsRow?.className).toContain("items-start");
    expect(metricsRow?.className).not.toContain("items-end");
    const secondaryList = position.element.closest("dl");
    expect(secondaryList?.className).toContain("items-start");
  });

  it("TC-F2-02 & TC-F2-03: ReportReader shows explicit modelLabel in footer and print header and falls back to humanAgentName", () => {
    const bundle: ReportBundle = {
      schemaVersion: 1,
      title: "AAPL 深度研报",
      markdown: "营收稳健 [ev_11111111]。",
      frozenEvidence: [makeEvidence({ evidenceId: "ev_11111111" })],
      generatedAt: "2026-12-30T10:00:00Z",
      audit: {
        validCitations: ["ev_11111111"],
        missingCitations: [],
        unusedEvidenceIds: [],
      },
    };

    const withLabel = mount(ReportReader, {
      props: {
        bundle,
        ticker: "AAPL",
        agentId: "codex",
        modelLabel: "Qwen4-35B-A3B · medium",
      },
    });
    mountedWrappers.push(withLabel);

    expect(withLabel.get("header").text()).toContain("Qwen4-35B-A3B · medium");
    expect(withLabel.get("header").text()).not.toContain("Codex");
    expect(withLabel.get("footer[data-testid='report-toolbar']").text()).toContain(
      "Qwen4-35B-A3B · medium",
    );
    expect(withLabel.get("footer[data-testid='report-toolbar']").text()).not.toContain("Codex");

    const fallback = mount(ReportReader, {
      props: {
        bundle,
        ticker: "AAPL",
        agentId: "codex",
      },
    });
    mountedWrappers.push(fallback);

    expect(fallback.get("header").text()).toContain("Codex");
    expect(fallback.get("footer[data-testid='report-toolbar']").text()).toContain("Codex");
  });

  it("TC-F2-04: ConversationTurn passes cleaned actual model name from catalog to ReportReader", () => {
    const catalog: ModelCatalog = {
      model: {
        id: "model",
        category: "model",
        currentValue: "qwen4-35b-a3b",
        options: [{ value: "qwen4-35b-a3b", name: "Qwen4-35B-A3B · ZDR" }],
      },
      effort: {
        id: "effort",
        category: "thought_level",
        currentValue: "medium",
        options: [{ value: "medium", name: "Medium" }],
      },
    };

    const bundle: ReportBundle = {
      schemaVersion: 1,
      sessionId: "sess_f2_04",
      title: "NVDA 分析报告",
      markdown: "核心收入持续增长 [ev_11111111]。",
      frozenEvidence: [makeEvidence({ evidenceId: "ev_11111111", sessionId: "sess_f2_04" })],
      generatedAt: "2026-12-30T10:00:00Z",
      audit: {
        validCitations: ["ev_11111111"],
        missingCitations: [],
        unusedEvidenceIds: [],
      },
    };

    const turn: SessionTurn = {
      id: "turn_f2_04",
      sessionId: "sess_f2_04",
      turnIndex: 1,
      prompt: "分析 NVDA 业绩",
      mode: "auto",
      agentId: "codex",
      skillId: null,
      status: "COMPLETED",
      report: bundle,
      actualConfig: {
        modelId: "qwen4-35b-a3b",
        effortId: "medium",
      },
      createdAt: "2026-12-30T09:50:00Z",
      completedAt: "2026-12-30T10:00:00Z",
    };

    const wrapper = mount(ConversationTurn, {
      props: {
        turn,
        catalog,
        ticker: "NVDA",
      },
    });
    mountedWrappers.push(wrapper);

    const footerText = wrapper.get("footer[data-testid='report-toolbar']").text();
    expect(footerText).toContain("Qwen4-35B-A3B · Medium");
    expect(footerText).not.toContain("ZDR");
    expect(footerText).not.toContain("Codex");
    const headerText = wrapper.get("header").text();
    expect(headerText).toContain("Qwen4-35B-A3B · Medium");
    expect(headerText).not.toContain("ZDR");
    expect(headerText).not.toContain("Codex");
  });

  it("FIN-09: renders FinancialTrendChart alongside QuantSummaryPanel in overview and opens citation drawer on badge click", async () => {
    const finEv = makeEvidence({
      evidenceId: "ev_f0900001",
      sessionId: "sess_fin_09",
      kind: "data",
      source: "eastmoney:fundamentals",
      title: "600519.SH 财务摘要",
      rawPayload: {
        market: "a_share",
        ticker: "600519.SH",
        name: "贵州茅台",
        reportingCurrency: "CNY",
        periods: [
          {
            reportDate: "2022-12-31",
            reportType: "2022年报",
            revenue: 127_554_000_000,
            revenueYoY: 16.53,
            netProfit: 62_716_000_000,
            netProfitYoY: 19.55,
          },
          {
            reportDate: "2023-12-31",
            reportType: "2023年报",
            revenue: 150_560_000_000,
            revenueYoY: 18.04,
            netProfit: 74_734_000_000,
            netProfitYoY: 19.16,
          },
          {
            reportDate: "2024-12-31",
            reportType: "2024年报",
            revenue: 174_144_000_000,
            revenueYoY: 15.66,
            netProfit: 86_228_000_000,
            netProfitYoY: 15.38,
          },
        ],
      },
    });
    const dcfEv = makeEvidence({
      evidenceId: "ev_d0900001",
      sessionId: "sess_fin_09",
      kind: "compute",
      source: "quant:dcf",
      title: "DCF 估值模型 (600519.SH)",
      rawPayload: {
        enterprise_value: 2_300_000_000_000,
        equity_value: 2_450_000_000_000,
        per_share: 1950.25,
        vs_market_cap_pct: 18.4,
        terminal_share_pct: 64.2,
      },
    });
    const bundle: ReportBundle = {
      schemaVersion: 1,
      sessionId: "sess_fin_09",
      title: "贵州茅台研究报告",
      markdown: "营收稳步增长 [ev_f0900001]，DCF 估值给出安全边际 [ev_d0900001]。",
      frozenEvidence: [finEv, dcfEv],
      audit: {
        validCitations: ["ev_f0900001", "ev_d0900001"],
        missingCitations: [],
        unusedEvidenceIds: [],
      },
      researchOverview: {
        version: 1,
        verdict: {
          rating: "buy",
          summary: "核心品牌壁垒稳固",
          evidenceIds: ["ev_f0900001"],
        },
      },
    };

    const wrapper = mountReportWithDrawer(bundle);
    mountedWrappers.push(wrapper);

    expect(wrapper.find('[data-testid="report-panel-overview"]').exists()).toBe(true);
    const chart = wrapper.get('[data-testid="financial-trend-chart"]');
    expect(chart.text()).toContain("600519.SH");
    expect(chart.text()).toContain("CNY");
    expect(wrapper.find('[data-testid="quant-summary-panel"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="quant-dcf-card"]').exists()).toBe(true);

    await chart.get('[data-testid="overview-reference-1"]').trigger("click");
    await nextTick();
    const drawer = document.body.querySelector('[data-testid="citation-drawer"]');
    expect(drawer).not.toBeNull();
    expect(drawer?.querySelector('[data-testid="citation-evidence-id"]')?.textContent).toContain(
      "ev_f0900001",
    );

    // Unstructured fallback view also renders FinancialTrendChart when view.valid is true
    const fallbackWrapper = mount(ReportReader, {
      props: {
        bundle: { ...bundle, researchOverview: undefined },
        ticker: "600519.SH",
      },
    });
    mountedWrappers.push(fallbackWrapper);
    expect(fallbackWrapper.find('[data-testid="report-view-tabs"]').exists()).toBe(false);
    expect(fallbackWrapper.find('[data-testid="financial-trend-chart"]').exists()).toBe(true);
  });

  it("FIN-12: gates FinancialTrendChart on plan/missingCitations and bridges unused financial evidence to CitationDrawer", async () => {
    const finEv = makeEvidence({
      evidenceId: "ev_f1200001",
      sessionId: "sess_fin_12",
      kind: "data",
      source: "eastmoney:fundamentals",
      title: "AAPL 财务摘要",
      rawPayload: {
        market: "a_share",
        ticker: "AAPL",
        name: "Apple Inc.",
        reportingCurrency: "USD",
        periods: [
          {
            reportDate: "2023-12-31",
            reportType: "2023年报",
            revenue: 383_000_000_000,
            netProfit: 97_000_000_000,
          },
          {
            reportDate: "2024-12-31",
            reportType: "2024年报",
            revenue: 391_000_000_000,
            netProfit: 100_000_000_000,
          },
        ],
      },
    });
    const otherDataEv = makeEvidence({
      evidenceId: "ev_d1200002",
      sessionId: "sess_fin_12",
      kind: "data",
      source: "yahoo:quote",
      title: "AAPL 行情快照",
    });

    const validBaseBundle: ReportBundle = {
      schemaVersion: 1,
      sessionId: "sess_fin_12",
      title: "AAPL 分析",
      markdown: "参考财报 [ev_f1200001]。",
      frozenEvidence: [finEv],
      audit: {
        validCitations: ["ev_f1200001"],
        missingCitations: [],
        unusedEvidenceIds: [],
      },
      researchOverview: {
        version: 1,
        verdict: {
          rating: "hold",
          summary: "基本面稳健",
          evidenceIds: ["ev_f1200001"],
        },
      },
    };

    // 1. plan: true hides FinancialTrendChart
    const planWrapper = mount(ReportReader, {
      props: { bundle: validBaseBundle, ticker: "AAPL", plan: true },
    });
    mountedWrappers.push(planWrapper);
    expect(planWrapper.find('[data-testid="financial-trend-chart"]').exists()).toBe(false);

    // 2. dangling citation in markdown hides FinancialTrendChart
    const danglingWrapper = mount(ReportReader, {
      props: {
        bundle: {
          ...validBaseBundle,
          markdown: "参考财报 [ev_f1200001] 与悬空引用 [ev_deadbeef]。",
        },
        ticker: "AAPL",
      },
    });
    mountedWrappers.push(danglingWrapper);
    expect(danglingWrapper.find('[data-testid="financial-trend-chart"]').exists()).toBe(false);

    // 3. missingCitations in bundle.audit hides FinancialTrendChart
    const auditMissingWrapper = mount(ReportReader, {
      props: {
        bundle: {
          ...validBaseBundle,
          audit: {
            validCitations: ["ev_f1200001"],
            missingCitations: ["ev_e1200001"],
            unusedEvidenceIds: [],
          },
        },
        ticker: "AAPL",
      },
    });
    mountedWrappers.push(auditMissingWrapper);
    expect(auditMissingWrapper.find('[data-testid="financial-trend-chart"]').exists()).toBe(false);

    // 4. Unused same-session financial evidence matching requestedTicker emits selectUnusedEvidence -> opens CitationDrawer
    const unusedFinBundle: ReportBundle = {
      schemaVersion: 1,
      sessionId: "sess_fin_12",
      title: "AAPL 概览",
      markdown: "参考行情 [ev_d1200002]。",
      frozenEvidence: [otherDataEv, finEv],
      audit: {
        validCitations: ["ev_d1200002"],
        missingCitations: [],
        unusedEvidenceIds: ["ev_f1200001"],
      },
      researchOverview: {
        version: 1,
        verdict: {
          rating: "hold",
          summary: "观察业绩趋势",
          evidenceIds: ["ev_d1200002"],
        },
      },
    };
    const unusedWrapper = mountReportWithDrawer(unusedFinBundle);
    mountedWrappers.push(unusedWrapper);

    const unusedBtn = unusedWrapper.get('[data-testid="financial-unused-evidence-AAPL"]');
    await unusedBtn.trigger("click");
    await nextTick();
    const drawer = document.body.querySelector('[data-testid="citation-drawer"]');
    expect(drawer).not.toBeNull();
    expect(drawer?.querySelector('[data-testid="citation-evidence-id"]')?.textContent).toContain(
      "ev_f1200001",
    );
  });
});

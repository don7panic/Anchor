// @vitest-environment happy-dom
import type {
  ClarificationAnswerRequest,
  ClarificationSet,
  EvidenceRecord,
  ReportBundle,
  ResearchMode,
  SessionTurn,
  SkillSummary,
  WorkbenchEvent,
} from "@anchor/shared";
import { WORKBENCH_SCHEMA_VERSION } from "@anchor/shared";
import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import App from "../src/App.vue";
import ChatComposer, { type ChatComposerSubmitPayload } from "../src/components/ChatComposer.vue";
import ClarificationCard from "../src/components/ClarificationCard.vue";
import ConversationTurn from "../src/components/ConversationTurn.vue";
import SidebarNav from "../src/components/SidebarNav.vue";
import SpecialistActivityCard from "../src/components/SpecialistActivityCard.vue";
import StageTimeline from "../src/components/StageTimeline.vue";
import {
  type BridgeWebSocket,
  type SpecialistActivityState,
  type TurnStreamState,
  type WebSocketConstructor,
  resetBridgeClient,
  useBridgeClient,
} from "../src/composables/useBridgeClient.js";

const ALL_16_SKILLS: SkillSummary[] = [
  {
    id: "company-snapshot",
    name: "Company Snapshot",
    group: "Companies",
    description: "Quick company price, valuation, and financials snapshot.",
    recommendedTools: ["yahoo_quote", "longport_financial_report_key_metrics"],
  },
  {
    id: "earnings-preview",
    name: "Earnings Preview",
    group: "Companies",
    description: "Pre-earnings checklist for upcoming quarterly report.",
    recommendedTools: ["longport_financial_report_key_metrics", "longport_filings"],
  },
  {
    id: "earnings-review",
    name: "Earnings Review",
    group: "Companies",
    description: "Post-earnings analysis of revenue, margins, EPS, and cash flow.",
    recommendedTools: ["longport_financial_report_key_metrics", "longport_filings"],
  },
  {
    id: "filing-review",
    name: "Filing Review",
    group: "Companies",
    description: "Deep dive into SEC 10-K / 10-Q / 8-K filings.",
    recommendedTools: ["longport_filings", "longport_financial_report_key_metrics"],
  },
  {
    id: "full-analysis",
    name: "Full Analysis",
    group: "Companies",
    description: "Comprehensive multi-discipline company analysis.",
    recommendedTools: ["yahoo_quote", "longport_financial_report_key_metrics", "quant_dcf"],
  },
  {
    id: "dcf-valuation",
    name: "DCF Valuation",
    group: "Valuation",
    description: "Intrinsic value model using discounted cash flows and WACC.",
    recommendedTools: ["quant_dcf", "longport_financial_report_key_metrics"],
  },
  {
    id: "relative-valuation",
    name: "Relative Valuation",
    group: "Valuation",
    description: "Peer multiples comparison and implied valuation.",
    recommendedTools: ["yahoo_quote", "quant_screen"],
  },
  {
    id: "scenario-analysis",
    name: "Scenario Analysis",
    group: "Valuation",
    description: "Bull, base, and bear case modeling with signposts.",
    recommendedTools: ["quant_dcf", "quant_calc"],
  },
  {
    id: "macro-outlook",
    name: "Macro Outlook",
    group: "Markets",
    description: "Treasury yields, credit spreads, indices, and cross-asset correlations.",
    recommendedTools: ["yahoo_price_history", "quant_correlation"],
  },
  {
    id: "market-brief",
    name: "Market Brief",
    group: "Markets",
    description: "Latest session market brief covering major equity indices.",
    recommendedTools: ["yahoo_quote", "quant_series"],
  },
  {
    id: "performance-comparison",
    name: "Performance Comparison",
    group: "Markets",
    description: "Side-by-side comparison of 2 to 5 instruments.",
    recommendedTools: ["quant_series", "quant_risk"],
  },
  {
    id: "sector-review",
    name: "Sector Review",
    group: "Markets",
    description: "Analysis of one market sector over a window.",
    recommendedTools: ["quant_indicators", "quant_screen"],
  },
  {
    id: "technical-analysis",
    name: "Technical Analysis",
    group: "Markets",
    description: "Price trend, momentum, and volatility bands via technical indicators.",
    recommendedTools: ["yahoo_price_history", "quant_indicators"],
  },
  {
    id: "portfolio-review",
    name: "Portfolio Review",
    group: "Risk",
    description: "Multi-holding portfolio risk, correlation, and weight optimization.",
    recommendedTools: ["quant_portfolio_risk", "quant_optimize_portfolio"],
  },
  {
    id: "risk-assessment",
    name: "Risk Assessment",
    group: "Risk",
    description: "Downside risk, deepest drawdown, and 1-day VaR/ES.",
    recommendedTools: ["quant_risk", "longport_financial_report_key_metrics"],
  },
  {
    id: "thesis-review",
    name: "Thesis Review",
    group: "Risk",
    description: "Structured devil's advocate challenge to an investment thesis.",
    recommendedTools: ["longport_filings", "quant_calc"],
  },
];

function makeEvidence(overrides: Partial<EvidenceRecord>): EvidenceRecord {
  return {
    evidenceId: "ev_11111111",
    sessionId: "sess_conv_1",
    kind: "data",
    source: "Longbridge",
    title: "AAPL FY2025 10-K",
    url: "https://www.longbridge.cn/quote/AAPL.US",
    asOf: "2026-12-19T10:00:00Z",
    summary: "Annual revenue grew to $400B.",
    rawPayload: { revenue: 400_000_000_000 },
    contentHash: "hash_1111",
    createdAt: "2026-12-19T10:00:00Z",
    ...overrides,
  };
}

function makeTurn(overrides: Partial<SessionTurn> = {}): SessionTurn {
  return {
    id: "turn_1",
    sessionId: "sess_conv_1",
    turnIndex: 1,
    prompt: "分析 AAPL 估值",
    mode: "auto",
    agentId: "agy",
    skillId: "full-analysis",
    status: "RUNNING",
    report: null,
    createdAt: "2026-12-19T10:00:00Z",
    completedAt: null,
    ...overrides,
  };
}

describe("Conversational Research UI (TC-P2-WEB-02 & TC-P2-WEB-03)", () => {
  const mountedWrappers: Array<{ unmount: () => void }> = [];

  afterEach(() => {
    while (mountedWrappers.length > 0) {
      mountedWrappers.pop()?.unmount();
    }
    resetBridgeClient();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("TC-P2-WEB-02: ChatComposer '/' opens 16 Skills in 4 groups, filters, mounts removable chip, toggles Auto/Plan and engine", async () => {
    const submitted: ChatComposerSubmitPayload[] = [];
    let cancelled = false;

    const wrapper = mount(ChatComposer, {
      props: {
        modelValue: "",
        skillId: null,
        mode: "auto" as ResearchMode,
        agentId: "agy",
        skills: ALL_16_SKILLS,
        agentOptions: [
          { id: "agy", label: "agy", available: true },
          { id: "codex", label: "codex", available: true },
        ],
        "onUpdate:modelValue": (val: string) => wrapper.setProps({ modelValue: val }),
        "onUpdate:skillId": (val: string | null) => wrapper.setProps({ skillId: val }),
        "onUpdate:mode": (val: ResearchMode) => wrapper.setProps({ mode: val }),
        "onUpdate:agentId": (val: string) => wrapper.setProps({ agentId: val }),
        onSubmit: (payload: ChatComposerSubmitPayload) => submitted.push(payload),
        onCancel: () => {
          cancelled = true;
        },
      },
    });
    mountedWrappers.push(wrapper);

    const textarea = wrapper.find('[data-testid="research-prompt-input"]');

    // Type "/" -> popover shows all 16 skills across 4 groups
    await textarea.setValue("/");
    await nextTick();

    const popover = wrapper.find('[data-testid="skill-slash-popover"]');
    expect(popover.exists()).toBe(true);
    expect(wrapper.find('[data-testid="skill-group-Companies"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="skill-group-Valuation"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="skill-group-Markets"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="skill-group-Risk"]').exists()).toBe(true);
    expect(popover.findAll('[role="option"]').length).toBe(16);

    // Filter by keyword "dcf" -> matches dcf-valuation
    await textarea.setValue("/dcf");
    await nextTick();
    const filteredOptions = wrapper
      .find('[data-testid="skill-slash-popover"]')
      .findAll('[role="option"]');
    expect(filteredOptions.length).toBe(1);
    expect(wrapper.find('[data-testid="skill-option-dcf-valuation"]').exists()).toBe(true);

    // Press Enter to select highlighted skill
    await textarea.trigger("keydown", { key: "Enter" });
    await nextTick();

    expect(wrapper.find('[data-testid="skill-slash-popover"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="selected-skill-chip"]').text()).toContain("/dcf-valuation");

    // Remove chip and verify
    await wrapper.find('[data-testid="clear-skill-btn"]').trigger("click");
    await nextTick();
    expect(wrapper.find('[data-testid="selected-skill-chip"]').exists()).toBe(false);

    // Open via trigger button and select with mouse
    await wrapper.find('[data-testid="skill-slash-trigger"]').trigger("click");
    await nextTick();
    expect(
      wrapper.find('[data-testid="skill-slash-popover"]').findAll('[role="option"]').length,
    ).toBe(16);
    await wrapper.find('[data-testid="skill-option-portfolio-review"]').trigger("mousedown");
    await nextTick();
    expect(wrapper.find('[data-testid="selected-skill-chip"]').text()).toContain(
      "/portfolio-review",
    );

    // Toggle Plan mode and select Codex engine via settings popover
    const settingsBtn = wrapper.find('[data-testid="advanced-research-settings"] button');
    await settingsBtn.trigger("click");
    await nextTick();
    await wrapper.find('[data-testid="mode-toggle-plan"]').trigger("click");
    await nextTick();
    expect(wrapper.find('[data-testid="active-plan-mode-chip"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="mode-toggle-plan"]').attributes("aria-pressed")).toBe(
      "true",
    );
    await wrapper
      .find('[data-testid="research-agent-select"]')
      .trigger("keydown", { key: "ArrowDown" });
    await nextTick();
    const codex = wrapper
      .findAll('[role="option"]')
      .find((option) => option.text().includes("Codex"));
    expect(codex).toBeDefined();
    await codex?.trigger("keydown", { key: "Enter" });
    await vi.waitFor(() => expect(wrapper.props("agentId")).toBe("codex"));
    await settingsBtn.trigger("click");
    await nextTick();

    const agentSelectText = wrapper.find('[data-testid="research-agent-select"]').text();
    expect(agentSelectText).toContain("Codex");

    // Shift+Enter should NOT submit; plain Enter submits
    await textarea.setValue("请先制定组合风险评估计划");
    await textarea.trigger("keydown", { key: "Enter", shiftKey: true });
    expect(submitted.length).toBe(0);

    await textarea.trigger("keydown", { key: "Enter", shiftKey: false });
    expect(submitted).toEqual([
      {
        prompt: "请先制定组合风险评估计划",
        mode: "plan",
        agentId: "codex",
        skillId: "portfolio-review",
      },
    ]);

    // While running: submit disabled and cancel button emits cancel
    await wrapper.setProps({ isRunning: true });
    await nextTick();
    expect(
      (wrapper.find('[data-testid="start-research-btn"]').element as HTMLButtonElement).disabled,
    ).toBe(true);
    const stopBtn = wrapper.find('[data-testid="cancel-session-btn"]');
    expect(stopBtn.exists()).toBe(true);
    expect(stopBtn.text()).toContain("停止");
    await stopBtn.trigger("click");
    expect(cancelled).toBe(true);
    expect(wrapper.text()).not.toMatch(/\b(ACP|MCP|stdio|JSON-RPC|Streamable HTTP)\b/i);
  });

  it("TC-P2-WEB-03: SpecialistActivityCard renders queued/running/completed/failed states and emits viewEvidence", async () => {
    const viewCalls: Array<{ evidenceId: string; specialist: SpecialistActivityState }> = [];

    const queuedCard = mount(SpecialistActivityCard, {
      props: {
        specialist: {
          subRunId: "sub_1",
          agent: "macro",
          label: "宏观策略研究",
          brief: "分析美债收益率走势",
          status: "queued",
          seq: 1,
          updatedAt: "2026-12-19T10:00:00Z",
        },
      },
    });
    mountedWrappers.push(queuedCard);
    expect(queuedCard.find('[data-testid="specialist-status-badge"]').text()).toBe("排队中");
    expect(queuedCard.text()).toContain("宏观策略");
    expect(queuedCard.find('[data-testid="view-specialist-report-btn"]').exists()).toBe(false);

    const runningCard = mount(SpecialistActivityCard, {
      props: {
        specialist: {
          subRunId: "sub_2",
          agent: "quant",
          label: "量化与技术研究",
          brief: "计算年化波动率与最大回撤",
          status: "running",
          seq: 2,
          updatedAt: "2026-12-19T10:00:05Z",
        },
      },
    });
    mountedWrappers.push(runningCard);
    expect(runningCard.find('[data-testid="specialist-status-badge"]').text()).toBe("分析中");
    expect(runningCard.text()).toContain("量化技术");

    const completedCard = mount(SpecialistActivityCard, {
      props: {
        specialist: {
          subRunId: "sub_3",
          agent: "equity",
          label: "权益基本面研究",
          brief: "完成 AAPL 10-K 营收与现金流折现核查",
          status: "completed",
          evidenceId: "ev_abcd1234",
          durationMs: 1500,
          seq: 3,
          updatedAt: "2026-12-19T10:00:10Z",
        },
      },
      attrs: {
        onViewEvidence: (evidenceId: string, specialist: SpecialistActivityState) => {
          viewCalls.push({ evidenceId, specialist });
        },
      },
    });
    mountedWrappers.push(completedCard);
    expect(completedCard.find('[data-testid="specialist-status-badge"]').text()).toBe("已完成");
    expect(completedCard.text()).toContain("1.5 s");
    const viewBtn = completedCard.find('[data-testid="view-specialist-report-btn"]');
    expect(viewBtn.exists()).toBe(true);
    expect(viewBtn.text()).toContain("查看专家报告");
    expect(viewBtn.text()).not.toContain("ev_abcd1234");
    await viewBtn.trigger("click");
    expect(viewCalls.length).toBe(1);
    expect(viewCalls[0]?.evidenceId).toBe("ev_abcd1234");

    const failedCard = mount(SpecialistActivityCard, {
      props: {
        specialist: {
          subRunId: "sub_4",
          agent: "risk",
          label: "风险评估",
          brief: "计算 1-day VaR",
          status: "failed",
          error: "数据源超时",
          seq: 4,
          updatedAt: "2026-12-19T10:00:15Z",
        },
      },
    });
    mountedWrappers.push(failedCard);
    expect(failedCard.find('[data-testid="specialist-status-badge"]').text()).toBe("失败");
    expect(failedCard.find('[data-testid="specialist-error"]').text()).toContain("详情见 Trace");
  });

  it("shows actual catalog labels and zero-tool follow-up reuse without changing the report", async () => {
    const evidence = makeEvidence({});
    const report: ReportBundle = {
      schemaVersion: 1,
      sessionId: evidence.sessionId,
      title: "Original",
      markdown: "Result [ev_11111111]",
      frozenEvidence: [evidence],
      audit: { validCitations: [evidence.evidenceId], missingCitations: [], unusedEvidenceIds: [] },
      generatedAt: evidence.createdAt,
    };
    const wrapper = mount(ConversationTurn, {
      props: {
        turn: makeTurn({
          turnIndex: 2,
          status: "COMPLETED",
          agentId: "codex",
          actualConfig: { modelId: "actual", effortId: "medium" },
          report,
        }),
        catalog: {
          model: {
            id: "model",
            name: "Model",
            currentValue: "actual",
            options: [{ value: "actual", name: "Actual label" }],
          },
          effort: {
            id: "effort",
            name: "Effort",
            currentValue: "medium",
            options: [{ value: "medium", name: "Medium" }],
          },
        },
      },
    });
    mountedWrappers.push(wrapper);
    expect(wrapper.get('[data-testid="turn-actual-config"]').text()).toBe(
      "· Actual label · Medium",
    );
    expect(wrapper.get('[data-testid="turn-process-toggle"]').text()).not.toContain(
      "已调用 0 次工具",
    );
    const base = {
      sessionId: evidence.sessionId,
      turnId: wrapper.props().turn.id,
      timestamp: report.generatedAt,
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
    };
    await wrapper.setProps({
      events: [
        { ...base, seq: 1, type: "session.state", status: "RUNNING" },
        { ...base, seq: 2, type: "run.completed", bundle: report },
      ],
    });
    expect(wrapper.get('[data-testid="turn-process-toggle"]').text()).toContain(
      "已调用 0 次工具 · 本轮新增 0 条证据 · 复用 1 条引用证据",
    );
    expect(report.title).toBe("Original");
  });

  it("counts idempotent re-fetches as reuse across turns in live and replay, including legacy evidence", async () => {
    const evidence = makeEvidence({});
    const fresh = makeEvidence({ evidenceId: "ev_22222222" });
    const report: ReportBundle = {
      schemaVersion: 1,
      sessionId: evidence.sessionId,
      markdown: "[ev_11111111] [ev_22222222]",
      frozenEvidence: [evidence, fresh],
      audit: {
        validCitations: [evidence.evidenceId, fresh.evidenceId],
        missingCitations: [],
        unusedEvidenceIds: [],
      },
    };
    const turn = makeTurn({ id: "turn_2", turnIndex: 2 });
    const base = {
      sessionId: turn.sessionId,
      timestamp: evidence.createdAt,
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
    };
    const recorded = (record: EvidenceRecord, seq: number, turnId?: string): WorkbenchEvent => ({
      ...base,
      seq,
      ...(turnId ? { turnId } : {}),
      type: "evidence.recorded",
      evidenceId: record.evidenceId,
      kind: record.kind,
      title: record.title,
      source: record.source,
      asOf: record.asOf,
      summary: record.summary,
    });
    const prior = recorded(evidence, 1); // Legacy no turnId.
    const start: WorkbenchEvent = {
      ...base,
      seq: 2,
      turnId: turn.id,
      type: "session.state",
      status: "RUNNING",
    };
    const repeat = recorded(evidence, 3, turn.id);
    const newRecord = recorded(fresh, 4, turn.id);
    const done: WorkbenchEvent = {
      ...base,
      seq: 5,
      turnId: turn.id,
      type: "run.completed",
      bundle: report,
    };
    const wrapper = mount(ConversationTurn, { props: { turn, events: [prior, start, repeat] } });
    mountedWrappers.push(wrapper);
    const summary = () => wrapper.get('[data-testid="turn-process-toggle"]').text();
    expect(summary()).toContain("本轮新增 0 条证据");
    expect(wrapper.get('[data-testid="timeline-evidence-count"]').text()).toBe("0 条证据");
    await wrapper.setProps({ events: [prior, start, repeat, newRecord] });
    expect(summary()).toContain("本轮新增 1 条证据");
    expect(wrapper.get('[data-testid="timeline-evidence-count"]').text()).toBe("1 条证据");
    await wrapper.setProps({
      turn: { ...turn, status: "COMPLETED", report },
      events: [done, newRecord, repeat, start, prior, repeat],
    });
    expect(summary()).toContain("本轮新增 1 条证据 · 复用 1 条引用证据");
    expect(wrapper.get('[data-testid="report-reader"]').text()).toContain("本轮新增 1 条");
    const previous = makeTurn({
      status: "COMPLETED",
      report: { ...report, frozenEvidence: [evidence] },
    });
    await wrapper.setProps({
      events: [start, repeat, newRecord, done],
      sessionTurns: [previous, turn],
    });
    expect(summary()).toContain("本轮新增 1 条证据 · 复用 1 条引用证据");
  });

  it("counts correlated tool calls once, without guessing historical call identities", async () => {
    const base = {
      sessionId: "sess_conv_1",
      turnId: "turn_1",
      timestamp: "2026-12-19T10:00:01Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "tool.called" as const,
      toolName: "yahoo_quote",
    };
    const starts: WorkbenchEvent[] = [
      { ...base, seq: 1, callId: "a", status: "started" },
      { ...base, seq: 2, callId: "b", status: "started" },
    ];
    const finished: WorkbenchEvent[] = [
      ...starts,
      { ...base, seq: 3, callId: "b", status: "failed" },
      { ...base, seq: 4, callId: "a", status: "succeeded" },
    ];
    const wrapper = mount(ConversationTurn, {
      props: { turn: makeTurn({ status: "RUNNING" }), events: starts },
    });
    mountedWrappers.push(wrapper);
    const summary = () => wrapper.get('[data-testid="turn-process-toggle"]').text();
    const rows = () => wrapper.findAll('[data-testid^="tool-call-item-"]');
    expect(summary()).toContain("已调用 2 次工具");
    expect(rows()).toHaveLength(1);
    expect(rows()[0]?.text()).toContain("×2");
    expect(rows().every((row) => row.text().includes("执行中"))).toBe(true);
    await wrapper.setProps({ events: finished });
    expect(summary()).toContain("已调用 2 次工具");
    expect(rows()).toHaveLength(2);
    expect(rows()[0]?.text()).toContain("已完成");
    expect(rows()[1]?.text()).toContain("已跳过");
    await wrapper.setProps({
      events: [
        ...finished,
        { ...base, seq: 5, status: "started" },
        { ...base, seq: 6, status: "succeeded" },
      ],
    });
    expect(summary()).toContain("调用次数无法精确统计");
    expect(wrapper.get('[data-testid="timeline-tool-calls"]').text()).toContain(
      "调用次数无法精确统计",
    );
    expect(rows()).toHaveLength(4);
    expect(rows()[2]?.text()).toContain("结果未知");
    expect(rows()[2]?.text()).not.toContain("执行中");
  });

  it("TC-P2-WEB-03: ConversationTurn expands process while running, auto-collapses on completion, and renders Plan execute button", async () => {
    const executedPlans: SessionTurn[] = [];
    const stream: TurnStreamState = {
      rawTrace: "",
      thoughtTrace: "",
      toolCalls: [
        {
          seq: 1,
          turnId: "turn_plan_1",
          toolName: "yahoo_quote",
          status: "succeeded",
          timestamp: "2026-12-19T10:00:01Z",
        },
      ],
      deniedTools: [],
      specialistRuns: [
        {
          subRunId: "sub_eq",
          agent: "equity",
          label: "权益基本面研究",
          brief: "核查营收增速",
          status: "completed",
          evidenceId: "ev_99998888",
          durationMs: 900,
          seq: 2,
          updatedAt: "2026-12-19T10:00:02Z",
        },
      ],
      clarification: null,
      runError: null,
    };

    const events: WorkbenchEvent[] = [
      {
        seq: 1,
        sessionId: "sess_conv_1",
        turnId: "turn_plan_1",
        timestamp: "2026-12-19T10:00:01Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.called",
        toolName: "yahoo_quote",
        status: "succeeded",
      },
      {
        seq: 2,
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        sessionId: "sess_conv_1",
        turnId: "turn_plan_1",
        timestamp: "2026-12-19T10:00:02Z",
        type: "specialist.status",
        subRunId: "sub_eq",
        agent: "equity",
        label: "权益基本面研究",
        brief: "核查营收增速",
        status: "completed",
        evidenceId: "ev_99998888",
        durationMs: 900,
      },
    ];

    const wrapper = mount(ConversationTurn, {
      props: {
        turn: makeTurn({
          id: "turn_plan_1",
          mode: "plan",
          status: "RUNNING",
          skillId: "dcf-valuation",
          prompt: "制定 AAPL DCF 研究计划",
        }),
        stream,
        events,
        ticker: "AAPL",
        isLatestTurn: true,
        isSessionRunning: true,
        onExecutePlan: (turn: SessionTurn) => executedPlans.push(turn),
      },
    });
    mountedWrappers.push(wrapper);

    // User bubble shows mode badge & skill chip
    expect(wrapper.find('[data-testid="turn-mode-badge"]').text()).toContain("计划模式");
    expect(wrapper.find('[data-testid="turn-skill-chip"]').text()).toContain("/dcf-valuation");

    // While running: process panel is expanded and specialist card is visible
    expect(wrapper.find('[data-testid="turn-process-body"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="specialist-card-sub_eq"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="execute-plan-btn"]').exists()).toBe(false);

    // Transition to COMPLETED with report -> process auto-collapses, report + execute-plan-btn appear
    const planBundle: ReportBundle = {
      schemaVersion: 1,
      sessionId: "sess_conv_1",
      title: "AAPL DCF 研究计划",
      markdown: "## 研究计划\n1. 收集 AAPL 财报 [ev_11111111]。",
      frozenEvidence: [makeEvidence({ evidenceId: "ev_11111111" })],
      audit: {
        validCitations: ["ev_11111111"],
        missingCitations: [],
        unusedEvidenceIds: [],
      },
      generatedAt: "2026-12-19T10:00:10Z",
    };

    await wrapper.setProps({
      turn: makeTurn({
        id: "turn_plan_1",
        mode: "plan",
        status: "COMPLETED",
        skillId: "dcf-valuation",
        prompt: "制定 AAPL DCF 研究计划",
        report: planBundle,
        completedAt: "2026-12-19T10:00:10Z",
      }),
      isSessionRunning: false,
    });
    await nextTick();

    expect(wrapper.find('[data-testid="turn-process-body"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="report-reader"]').exists()).toBe(true);

    // User can manually toggle to re-expand process & specialist cards
    await wrapper.find('[data-testid="turn-process-toggle"]').trigger("click");
    await nextTick();
    expect(wrapper.find('[data-testid="turn-process-body"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="specialist-card-sub_eq"]').exists()).toBe(true);

    const execBtn = wrapper.find('[data-testid="execute-plan-btn"]');
    expect(execBtn.exists()).toBe(true);
    expect(execBtn.text()).toContain("按此计划执行");

    await execBtn.trigger("click");
    expect(executedPlans.length).toBe(1);
    expect(executedPlans[0]?.id).toBe("turn_plan_1");
  });

  it("shows actual configuration immediately for first turn, retry and cross-engine resume", async () => {
    class StubSocket implements BridgeWebSocket {
      readyState = 1;
      send(): void {}
      close(): void {}
    }
    const session = {
      id: "sess_conv_1",
      title: "Research",
      ticker: null,
      status: "RUNNING",
      preferredAgent: "codex",
      createdAt: "2026-12-19T10:00:00Z",
      updatedAt: "2026-12-19T10:00:00Z",
    } as const;
    const base = {
      sessionId: session.id,
      timestamp: session.createdAt,
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
    } as const;
    let attempt = 0;
    const requests: unknown[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/auth/session") return new Response(null, { status: 204 });
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (url.endsWith("/api/preflight"))
        return json({
          preference: { agentId: "codex" },
          agents: [
            { id: "codex", name: "Codex", command: "codex", available: true },
            { id: "agy", name: "Antigravity", command: "agy", enabled: false, available: true },
          ],
          datasources: {
            yahoo: true,
            longport: { configured: false },
          },
        });
      if (url.endsWith("/api/skills")) return json({ skills: [] });
      if (url.endsWith("/api/sessions") && init?.method === "POST") return json({ session }); // legacy response fallback
      if (url.endsWith("/api/sessions")) return json({ sessions: [] });
      if (url.endsWith("/resume")) {
        requests.push(JSON.parse(String(init?.body)));
        attempt++;
        const turn = makeTurn({
          id: attempt === 1 ? "turn_1" : "turn_2",
          turnIndex: attempt === 1 ? 1 : 2,
          agentId: "codex",
        });
        client.ingestEvents([
          { ...base, turnId: turn.id, seq: attempt * 10, type: "session.state", status: "RUNNING" },
          {
            ...base,
            turnId: turn.id,
            seq: attempt * 10 + 1,
            type: "config.confirmed",
            modelId: `actual-${attempt}`,
            effortId: "medium",
          },
        ]);
        return json({ session, turn });
      }
      return json({});
    });
    const client = useBridgeClient({
      fetchImpl,
      WebSocketImpl: StubSocket as unknown as WebSocketConstructor,
      autoReconnect: false,
    });
    const wrapper = mount(App);
    mountedWrappers.push(wrapper);
    await vi.waitFor(() => expect(client.preflight.value).not.toBeNull());
    await client.createSession({ prompt: "research", agentId: "codex" });
    client.ingestEvents([
      {
        ...base,
        turnId: "turn_1",
        seq: 1,
        type: "config.confirmed",
        modelId: "first",
        effortId: "medium",
      },
    ]);
    await nextTick();
    expect(wrapper.find('[data-testid="conversation-turn-1"]').text()).toContain("first · medium");
    client.ingestEvents([
      { ...base, turnId: "turn_1", seq: 2, type: "session.state", status: "FAILED" },
    ]);
    await nextTick();
    expect(wrapper.find('[data-testid="resume-agent-select"]').text()).not.toContain("Antigravity");
    await wrapper.find('[data-testid="resume-switch-agent-btn"]').trigger("click");
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="conversation-turn-1"]').text()).toContain(
        "actual-1 · medium",
      ),
    );
    expect(requests[0]).toEqual({ agentId: "codex" });
    // Simulate switching from an older agy turn to Codex (new turn ID).
    await client.resumeSession(session.id, "codex");
    await nextTick();
    expect(wrapper.find('[data-testid="conversation-turn-2"]').text()).toContain(
      "actual-2 · medium",
    );
    client.ingestEvents([
      { ...base, turnId: "turn_2", seq: 22, type: "session.state", status: "RUNNING" },
      {
        ...base,
        turnId: "turn_2",
        seq: 23,
        type: "config.confirmed",
        modelId: "specialist",
        subRunId: "sub",
      },
    ]);
    await nextTick();
    expect(wrapper.find('[data-testid="conversation-turn-2"]').text()).toContain(
      "模型未记录/待确认",
    );
  });

  it("keeps the last rapid model choice and restores its saved preference on remount", async () => {
    class StubSocket implements BridgeWebSocket {
      readyState = 1;
      send(): void {}
      close(): void {}
    }
    let preference = { agentId: "codex", modelId: "a", effortId: "medium" };
    const saves: (typeof preference)[] = [];
    const catalog = (modelId: string) => ({
      model: {
        id: "model",
        category: "model",
        currentValue: modelId,
        options: ["a", "b", "c"].map((value) => ({ value, name: value })),
      },
      effort: {
        id: "effort",
        category: "thought_level",
        currentValue: "medium",
        options: [{ value: "medium", name: "Medium" }],
      },
    });
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/auth/session") return new Response(null, { status: 204 });
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (url.endsWith("/api/preflight"))
        return json({
          preference,
          agents: [
            { id: "codex", name: "Codex", command: "codex-acp", available: true },
            { id: "agy", name: "Antigravity", command: "agy", enabled: false, available: true },
          ],
          datasources: {
            yahoo: true,
            longport: { configured: false },
          },
        });
      if (url.endsWith("/api/model-catalog")) {
        const { modelId } = JSON.parse(String(init?.body));
        return json(catalog(modelId ?? "a"));
      }
      if (url.endsWith("/api/research-preference")) {
        preference = JSON.parse(String(init?.body));
        saves.push(preference);
        return json(preference);
      }
      if (url.endsWith("/api/skills")) return json({ skills: [] });
      if (url.endsWith("/api/sessions")) return json({ sessions: [] });
      return json({});
    });
    const setup = () => {
      useBridgeClient({
        fetchImpl,
        WebSocketImpl: StubSocket as unknown as WebSocketConstructor,
        autoReconnect: false,
      });
      return mount(App);
    };
    const wrapper = setup();
    mountedWrappers.push(wrapper);
    const select = () => wrapper.get<HTMLButtonElement>('[data-testid="research-model-select"]');
    await vi.waitFor(() => expect(select().element.disabled).toBe(false));
    const component = wrapper.getComponent({ name: "ModelSelector" });
    component.vm.$emit("model", "b");
    component.vm.$emit("model", "c");
    await vi.waitFor(() => expect(preference.modelId).toBe("c"));
    expect(saves.map((p) => p.modelId)).not.toContain("b");
    expect(select().attributes("data-value")).toBe("c");
    wrapper.unmount();
    mountedWrappers.pop();
    resetBridgeClient();
    const reloaded = setup();
    mountedWrappers.push(reloaded);
    await vi.waitFor(() =>
      expect(
        reloaded
          .get<HTMLButtonElement>('[data-testid="research-model-select"]')
          .attributes("data-value"),
      ).toBe("c"),
    );
    expect(reloaded.find('[data-testid="research-agent-select"]').text()).not.toContain(
      "Antigravity",
    );
  });

  it("App.vue full multi-turn conversational flow: '/' skill, Plan -> Execute Plan -> Specialist report & CitationDrawer, no protocol jargon", async () => {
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
              { id: "agy", name: "Antigravity", available: true, command: "agy" },
              { id: "codex", name: "Codex", available: true, command: "codex" },
            ],
            datasources: {
              yahoo: true,
              longport: { configured: false },
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/skills")) {
        return new Response(JSON.stringify({ skills: ALL_16_SKILLS }), { status: 200 });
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
              id: "sess_multi_1",
              title: "AAPL 多专家深度研究",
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
      if (url.endsWith("/api/sessions/sess_multi_1/turns") && method === "POST") {
        const parsedBody = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {};
        return new Response(
          JSON.stringify({
            session: {
              id: "sess_multi_1",
              title: "AAPL 多专家深度研究",
              ticker: "AAPL",
              status: "RUNNING",
              preferredAgent: String(parsedBody.agentId ?? "agy"),
              createdAt: "2026-12-19T10:00:00Z",
              updatedAt: "2026-12-19T10:01:00Z",
            },
            turn: {
              id: "turn_2",
              sessionId: "sess_multi_1",
              turnIndex: 2,
              prompt: String(parsedBody.prompt ?? ""),
              mode: parsedBody.mode === "plan" ? "plan" : "auto",
              agentId: String(parsedBody.agentId ?? "agy"),
              skillId: typeof parsedBody.skillId === "string" ? parsedBody.skillId : null,
              status: "RUNNING",
              report: null,
              createdAt: "2026-12-19T10:01:00Z",
              completedAt: null,
            },
          }),
          { status: 201 },
        );
      }
      if (url.endsWith("/api/sessions/sess_multi_1") && method === "GET") {
        return new Response(
          JSON.stringify({
            session: {
              id: "sess_multi_1",
              title: "AAPL 多专家深度研究",
              ticker: "AAPL",
              status: "COMPLETED",
              preferredAgent: "agy",
              createdAt: "2026-12-19T10:00:00Z",
              updatedAt: "2026-12-19T10:00:30Z",
            },
            turns: [
              {
                id: "turn_1",
                sessionId: "sess_multi_1",
                turnIndex: 1,
                prompt: "制定 AAPL 深度分析计划",
                mode: "plan",
                agentId: "agy",
                skillId: "full-analysis",
                status: "COMPLETED",
                report: {
                  schemaVersion: 1,
                  sessionId: "sess_multi_1",
                  title: "AAPL 研究计划",
                  markdown: "## 计划\n按步骤执行分析 [ev_11111111]。",
                  frozenEvidence: [makeEvidence({ evidenceId: "ev_11111111" })],
                  audit: {
                    validCitations: ["ev_11111111"],
                    missingCitations: [],
                    unusedEvidenceIds: [],
                  },
                },
                createdAt: "2026-12-19T10:00:00Z",
                completedAt: "2026-12-19T10:00:30Z",
              },
            ],
            report: null,
            evidence: [makeEvidence({ evidenceId: "ev_11111111" })],
            events: [],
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
    await new Promise((r) => setTimeout(r, 15));
    await nextTick();

    // Startup calls /api/skills, /api/preflight, /api/sessions
    expect(requests.some((r) => r.url.endsWith("/api/skills"))).toBe(true);
    expect(client.skills.value.length).toBe(16);

    // Home renders 4 curated scenario cards
    expect(wrapper.find('[data-testid="quick-example-0"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="quick-example-1"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="quick-example-2"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="quick-example-3"]').exists()).toBe(true);

    // Type "/" to open 16 Skills popover, pick full-analysis, toggle Plan mode, submit
    const homeInput = wrapper.find('[data-testid="research-prompt-input"]');
    await homeInput.setValue("/full");
    await nextTick();
    expect(wrapper.find('[data-testid="skill-option-full-analysis"]').exists()).toBe(true);
    await wrapper.find('[data-testid="skill-option-full-analysis"]').trigger("mousedown");
    await nextTick();

    const homeSettingsBtn = wrapper.find('[data-testid="advanced-research-settings"] button');
    await homeSettingsBtn.trigger("click");
    await nextTick();
    await wrapper.find('[data-testid="mode-toggle-plan"]').trigger("click");
    await homeSettingsBtn.trigger("click");
    await nextTick();
    await homeInput.setValue("制定 AAPL 深度分析计划");
    await wrapper.find('[data-testid="new-research-form"]').trigger("submit");
    await nextTick();
    await new Promise((r) => setTimeout(r, 15));
    await nextTick();

    const createReq = requests.find((r) => r.url.endsWith("/api/sessions") && r.method === "POST");
    expect(JSON.parse(createReq?.body ?? "{}")).toMatchObject({
      prompt: "制定 AAPL 深度分析计划",
      mode: "plan",
      skillId: "full-analysis",
      agentId: "agy",
    });

    // Simulate Turn 1 plan completion -> loads turn_1 from GET /api/sessions/sess_multi_1
    await client.getSession("sess_multi_1");
    await nextTick();

    expect(wrapper.find('[data-testid="conversation-turn-1"]').exists()).toBe(true);
    const executePlanBtn = wrapper.find('[data-testid="execute-plan-btn"]');
    expect(executePlanBtn.exists()).toBe(true);

    // Click "按此计划执行" -> creates Turn 2 with mode: "auto"
    await executePlanBtn.trigger("click");
    await nextTick();
    await new Promise((r) => setTimeout(r, 15));
    await nextTick();

    const turnReq = requests.find((r) => r.url.endsWith("/api/sessions/sess_multi_1/turns"));
    expect(turnReq).toBeDefined();
    expect(JSON.parse(turnReq?.body ?? "{}")).toMatchObject({
      mode: "auto",
      skillId: "full-analysis",
    });

    expect(wrapper.find('[data-testid="conversation-turn-2"]').exists()).toBe(true);

    // Ingest Turn 2 specialist.status (queued -> running -> completed) & evidence.recorded
    client.ingestEvents([
      {
        seq: 10,
        sessionId: "sess_multi_1",
        turnId: "turn_2",
        timestamp: "2026-12-19T10:01:05Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "specialist.status",
        subRunId: "sub_quant_2",
        agent: "quant",
        label: "量化与技术研究",
        brief: "分析 AAPL 波动率与夏普比率 <script>alert(9)</script>",
        status: "queued",
      },
      {
        seq: 11,
        sessionId: "sess_multi_1",
        turnId: "turn_2",
        timestamp: "2026-12-19T10:01:08Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "specialist.status",
        subRunId: "sub_quant_2",
        agent: "quant",
        label: "量化与技术研究",
        brief: "分析 AAPL 波动率与夏普比率",
        status: "running",
      },
      {
        seq: 12,
        sessionId: "sess_multi_1",
        turnId: "turn_2",
        timestamp: "2026-12-19T10:01:12Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "evidence.recorded",
        evidenceId: "ev_abcd1234",
        kind: "agent_report",
        source: "specialist:quant",
        title: "量化与技术研究 专项报告",
        asOf: "2026-12-19T10:01:12Z",
        summary: "AAPL 年化波动率 24.5%，最大回撤 -18.2%。",
      },
      {
        seq: 13,
        sessionId: "sess_multi_1",
        turnId: "turn_2",
        timestamp: "2026-12-19T10:01:13Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "specialist.status",
        subRunId: "sub_quant_2",
        agent: "quant",
        label: "量化与技术研究",
        brief: "已完成量化指标与风险收益测算",
        status: "completed",
        evidenceId: "ev_abcd1234",
        durationMs: 4200,
      },
    ]);
    await nextTick();

    const turn2 = wrapper.find('[data-testid="conversation-turn-2"]');
    const specCard = turn2.find('[data-testid="specialist-card-sub_quant_2"]');
    expect(specCard.exists()).toBe(true);
    expect(specCard.find('[data-testid="specialist-status-badge"]').text()).toBe("已完成");

    // Click "查看专家报告" -> opens CitationDrawer with agent_report evidence
    await specCard.find('[data-testid="view-specialist-report-btn"]').trigger("click");
    await nextTick();

    const drawerEl = document.body.querySelector('[data-testid="citation-drawer"]');
    expect(drawerEl).not.toBeNull();
    expect(drawerEl?.textContent).toContain("ev_abcd1234");
    expect(drawerEl?.textContent).toContain("AAPL 年化波动率 24.5%");

    // Complete Turn 2 with cited report -> click [1] badge -> opens CitationDrawer
    client.ingestEvents([
      {
        seq: 14,
        sessionId: "sess_multi_1",
        turnId: "turn_2",
        timestamp: "2026-12-19T10:01:20Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "run.completed",
        bundle: {
          schemaVersion: 1,
          sessionId: "sess_multi_1",
          title: "AAPL 多专家深度投研报告",
          markdown: "综合基本面 [ev_11111111] 与量化分析 [ev_abcd1234]。",
          frozenEvidence: [
            makeEvidence({ evidenceId: "ev_11111111" }),
            makeEvidence({
              evidenceId: "ev_abcd1234",
              kind: "agent_report",
              source: "specialist:quant",
              title: "量化与技术研究 专项报告",
              summary: "AAPL 年化波动率 24.5%。",
            }),
          ],
          audit: {
            validCitations: ["ev_11111111", "ev_abcd1234"],
            missingCitations: [],
            unusedEvidenceIds: [],
          },
          generatedAt: "2026-12-19T10:01:20Z",
        },
      },
    ]);
    await nextTick();

    // Click [1] inside Turn 2 report
    await turn2.find('[data-testid="citation-badge-1"]').trigger("click");
    await nextTick();
    expect(document.body.querySelector('[data-testid="citation-drawer"]')?.textContent).toContain(
      "ev_11111111",
    );

    // Ensure no protocol jargon anywhere in rendered UI
    const allText = `${wrapper.text()} ${document.body.textContent ?? ""}`;
    expect(allText).not.toMatch(/\b(ACP|MCP|stdio|JSON-RPC|Streamable HTTP)\b/i);
  });

  it("TC-WEB-04: ClarificationCard renders multi-question options, custom validation, XSS sanitization, submit payload, and answered read-only state", async () => {
    const submitted: ClarificationAnswerRequest[] = [];
    const set: ClarificationSet = {
      turnId: "turn_c_1",
      sessionId: "sess_c_1",
      questions: [
        {
          id: "horizon",
          prompt: "请选择投资周期 <script>alert('xss')</script>",
          options: [
            { id: "short", label: "短期 <img src=x onerror=alert(1)>", custom: false },
            { id: "long", label: "长期（3-5 年）", custom: false },
          ],
          allowCustom: false,
        },
        {
          id: "focus",
          prompt: "最关注的指标维度？",
          options: [
            { id: "pe", label: "市盈率", custom: false },
            { id: "custom_opt", label: "自定义指标", custom: true },
          ],
          allowCustom: false,
        },
      ],
      createdAt: "2026-12-24T10:00:00.000Z",
      expiresAt: "2026-12-24T10:30:00.000Z",
    };

    const wrapper = mount(ClarificationCard, {
      props: {
        clarification: {
          set,
          answers: [],
          status: "pending",
        },
        onSubmit: (payload: ClarificationAnswerRequest) => submitted.push(payload),
      },
    });
    mountedWrappers.push(wrapper);

    // XSS sanitization check: no script/img tags injected in DOM
    expect(wrapper.find("script").exists()).toBe(false);
    expect(wrapper.find("img").exists()).toBe(false);
    expect(wrapper.text()).not.toContain("<script>");

    // Submit button disabled initially
    const submitBtn = () =>
      wrapper.find('[data-testid="clarification-submit-btn"]').element as HTMLButtonElement;
    expect(submitBtn().disabled).toBe(true);

    // Select option on Q1, custom input on Q2 not visible until custom option selected
    await wrapper.find('[data-testid="clarification-option-horizon-long"]').trigger("click");
    expect(wrapper.find('[data-testid="clarification-custom-input-focus"]').exists()).toBe(false);
    expect(submitBtn().disabled).toBe(true);

    // Select custom option on Q2 -> input appears, still disabled until non-empty text
    await wrapper.find('[data-testid="clarification-option-focus-custom_opt"]').trigger("click");
    await nextTick();
    const customInput = wrapper.find('[data-testid="clarification-custom-input-focus"]');
    expect(customInput.exists()).toBe(true);
    expect(submitBtn().disabled).toBe(true);

    // Enter custom text -> submit enabled
    await customInput.setValue("自由现金流折现");
    await nextTick();
    expect(submitBtn().disabled).toBe(false);

    await wrapper.find('[data-testid="clarification-submit-btn"]').trigger("click");
    expect(submitted).toEqual([
      {
        answerToTurnId: "turn_c_1",
        answers: [
          { questionId: "horizon", optionId: "long" },
          { questionId: "focus", optionId: "custom_opt", customText: "自由现金流折现" },
        ],
      },
    ]);

    // Transition to answered read-only state
    await wrapper.setProps({
      clarification: {
        set,
        answers: [
          { answerToTurnId: "turn_c_1", questionId: "horizon", optionId: "long" },
          {
            answerToTurnId: "turn_c_1",
            questionId: "focus",
            optionId: "custom_opt",
            customText: "自由现金流折现",
          },
        ],
        status: "answered",
      },
    });
    await nextTick();
    expect(wrapper.find('[data-testid="clarification-answered-summary"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="clarification-submit-btn"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("已补充澄清");
    expect(wrapper.text()).toContain("长期（3-5 年）");
    expect(wrapper.text()).toContain("自由现金流折现");
  });

  it("renders AWAITING_CLARIFICATION labels cleanly in StageTimeline, SidebarNav, and App while disabling followup composer", async () => {
    const timeline = mount(StageTimeline, {
      props: {
        events: [],
        sessionStatus: "AWAITING_CLARIFICATION",
      },
    });
    mountedWrappers.push(timeline);
    expect(timeline.find('[data-testid="timeline-status-badge"]').text()).toBe("等待澄清");
    expect(timeline.find('[data-testid="timeline-error-alert"]').exists()).toBe(false);

    const sidebar = mount(SidebarNav, {
      props: {
        sessions: [
          {
            id: "sess_wait_1",
            title: "待澄清研究",
            ticker: "NVDA",
            status: "AWAITING_CLARIFICATION",
            preferredAgent: "codex",
            createdAt: "2026-12-24T10:00:00Z",
            updatedAt: "2026-12-24T10:00:05Z",
          },
        ],
        activeSessionId: "sess_wait_1",
        envStatus: { tone: "ok", label: "引擎就绪" },
      },
    });
    mountedWrappers.push(sidebar);
    expect(sidebar.find('[data-testid="session-item-sess_wait_1"]').text()).toContain("等待澄清");

    // App integration: pendingClarification renders card, disables bottom composer, submits answer
    class StubSocket implements BridgeWebSocket {
      readyState = 1;
      send(): void {}
      close(): void {}
    }
    const pendingSet: ClarificationSet = {
      turnId: "turn_wait_1",
      sessionId: "sess_wait_1",
      questions: [
        {
          id: "scope",
          prompt: "请选择研究范围",
          options: [
            { id: "us", label: "仅美股", custom: false },
            { id: "global", label: "全球同业", custom: false },
          ],
          allowCustom: false,
        },
      ],
      createdAt: "2026-12-24T10:00:00.000Z",
      expiresAt: "2026-12-24T10:30:00.000Z",
    };
    const postedAnswers: unknown[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/auth/session") return new Response(null, { status: 204 });
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (url.endsWith("/api/preflight")) {
        return json({
          preference: { agentId: "codex" },
          agents: [{ id: "codex", name: "Codex", command: "codex", available: true }],
          datasources: { yahoo: true, longport: { configured: false } },
        });
      }
      if (url.endsWith("/api/skills")) return json({ skills: [] });
      if (url.endsWith("/api/sessions")) return json({ sessions: [] });
      if (url.endsWith("/api/sessions/sess_wait_1")) {
        return json({
          session: {
            id: "sess_wait_1",
            title: "待澄清研究",
            ticker: "NVDA",
            status: "AWAITING_CLARIFICATION",
            preferredAgent: "codex",
            createdAt: "2026-12-24T10:00:00Z",
            updatedAt: "2026-12-24T10:00:05Z",
          },
          turns: [
            makeTurn({
              id: "turn_wait_1",
              sessionId: "sess_wait_1",
              status: "AWAITING_CLARIFICATION",
              agentId: "codex",
            }),
          ],
          report: null,
          evidence: [],
          events: [],
          pendingClarification: pendingSet,
        });
      }
      if (url.endsWith("/api/sessions/sess_wait_1/clarifications/turn_wait_1/answer")) {
        postedAnswers.push(JSON.parse(String(init?.body)));
        return json({
          set: pendingSet,
          answer: { answerToTurnId: "turn_wait_1", questionId: "scope", optionId: "global" },
          resumed: true,
          session: {
            id: "sess_wait_1",
            title: "待澄清研究",
            ticker: "NVDA",
            status: "RUNNING",
            preferredAgent: "codex",
            createdAt: "2026-12-24T10:00:00Z",
            updatedAt: "2026-12-24T10:01:00Z",
          },
          turn: makeTurn({
            id: "turn_wait_1",
            sessionId: "sess_wait_1",
            status: "RUNNING",
            agentId: "codex",
          }),
        });
      }
      return json({});
    });

    const client = useBridgeClient({
      fetchImpl,
      WebSocketImpl: StubSocket as unknown as WebSocketConstructor,
      autoReconnect: false,
    });
    const app = mount(App);
    mountedWrappers.push(app);
    await vi.waitFor(() => expect(client.preflight.value).not.toBeNull());
    await client.loadSession("sess_wait_1");
    await nextTick();

    expect(app.find('[data-testid="session-status-badge"]').text()).toContain("等待澄清");
    expect(app.find('[data-testid="turn-process-toggle"]').text()).toContain("等待您补充澄清");
    expect(app.find('[data-testid="quota-resume-banner"]').exists()).toBe(false);
    expect(app.find('[data-testid="clarification-card"]').exists()).toBe(true);

    const followupInput = app.find(
      '[data-testid="followup-composer-dock"] [data-testid="research-prompt-input"]',
    );
    expect((followupInput.element as HTMLTextAreaElement).disabled).toBe(true);
    expect(followupInput.attributes("placeholder")).toBe("请先回答上方的澄清问题");

    await app.find('[data-testid="clarification-option-scope-global"]').trigger("click");
    await app.find('[data-testid="clarification-submit-btn"]').trigger("click");
    await vi.waitFor(() => expect(client.sessionStatus.value).toBe("RUNNING"));
    expect(postedAnswers).toEqual([
      {
        answerToTurnId: "turn_wait_1",
        questionId: "scope",
        optionId: "global",
      },
    ]);
  });

  it("does not render a submittable ClarificationCard when a turn transitions from question.asked to INTERRUPTED (including reload events replay)", async () => {
    const askedSet: ClarificationSet = {
      turnId: "turn_int_1",
      sessionId: "sess_int_1",
      questions: [
        {
          id: "scope",
          prompt: "请选择研究范围",
          options: [
            { id: "us", label: "仅美股", custom: false },
            { id: "global", label: "全球同业", custom: false },
          ],
          allowCustom: false,
        },
      ],
      createdAt: "2026-12-24T10:00:00.000Z",
      expiresAt: "2026-12-24T10:30:00.000Z",
    };

    // 1. Direct ConversationTurn check: pending stream clarification on an INTERRUPTED turn stays hidden
    const directTurn = mount(ConversationTurn, {
      props: {
        turn: makeTurn({
          id: "turn_int_1",
          sessionId: "sess_int_1",
          status: "INTERRUPTED",
          agentId: "codex",
          completedAt: "2026-12-24T10:01:00.000Z",
        }),
        stream: {
          rawTrace: "",
          thoughtTrace: "",
          toolCalls: [],
          deniedTools: [],
          specialistRuns: [],
          clarification: {
            set: askedSet,
            answers: [],
            status: "pending",
          },
          runError: null,
        },
        evidence: [],
        isLatestTurn: true,
        canResume: true,
      },
    });
    mountedWrappers.push(directTurn);
    expect(directTurn.find('[data-testid="clarification-card"]').exists()).toBe(false);
    expect(directTurn.find('[data-testid="clarification-submit-btn"]').exists()).toBe(false);

    // 2. Reload events replay check: question.asked followed by session.state(INTERRUPTED)
    class StubSocket implements BridgeWebSocket {
      readyState = 1;
      send(): void {}
      close(): void {}
    }
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/auth/session") return new Response(null, { status: 204 });
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (url.endsWith("/api/preflight")) {
        return json({
          preference: { agentId: "codex" },
          agents: [{ id: "codex", name: "Codex", command: "codex", available: true }],
          datasources: { yahoo: true, longport: { configured: false } },
        });
      }
      if (url.endsWith("/api/skills")) return json({ skills: [] });
      if (url.endsWith("/api/sessions")) return json({ sessions: [] });
      if (url.endsWith("/api/sessions/sess_int_1")) {
        return json({
          session: {
            id: "sess_int_1",
            title: "已中断澄清研究",
            ticker: "NVDA",
            status: "INTERRUPTED",
            preferredAgent: "codex",
            createdAt: "2026-12-24T10:00:00Z",
            updatedAt: "2026-12-24T10:01:00Z",
          },
          turns: [
            makeTurn({
              id: "turn_int_1",
              sessionId: "sess_int_1",
              status: "INTERRUPTED",
              agentId: "codex",
              completedAt: "2026-12-24T10:01:00Z",
            }),
          ],
          report: null,
          evidence: [],
          events: [
            {
              schemaVersion: 1,
              seq: 1,
              type: "session.state",
              sessionId: "sess_int_1",
              turnId: "turn_int_1",
              status: "RUNNING",
              agentId: "codex",
              timestamp: "2026-12-24T10:00:01.000Z",
            },
            {
              schemaVersion: 1,
              seq: 2,
              type: "question.asked",
              sessionId: "sess_int_1",
              turnId: "turn_int_1",
              payload: askedSet,
              timestamp: "2026-12-24T10:00:05.000Z",
            },
            {
              schemaVersion: 1,
              seq: 3,
              type: "session.state",
              sessionId: "sess_int_1",
              turnId: "turn_int_1",
              status: "INTERRUPTED",
              agentId: "codex",
              reason: "研究任务已被用户取消",
              timestamp: "2026-12-24T10:01:00.000Z",
            },
          ],
          pendingClarification: null,
        });
      }
      return json({});
    });

    const client = useBridgeClient({
      fetchImpl,
      WebSocketImpl: StubSocket as unknown as WebSocketConstructor,
      autoReconnect: false,
    });
    const app = mount(App);
    mountedWrappers.push(app);
    await vi.waitFor(() => expect(client.preflight.value).not.toBeNull());
    await client.loadSession("sess_int_1");
    await nextTick();

    expect(client.sessionStatus.value).toBe("INTERRUPTED");
    expect(client.pendingClarification.value).toBeNull();
    expect(client.turnStreams.value.turn_int_1?.clarification).toBeNull();
    expect(app.find('[data-testid="clarification-card"]').exists()).toBe(false);
    expect(app.find('[data-testid="clarification-submit-btn"]').exists()).toBe(false);
  });

  it("ChatComposer switches smoothly between Gemini single-line pill and rounded-[24px] card", async () => {
    const wrapper = mount(ChatComposer, {
      props: {
        modelValue: "",
        skillId: null,
        mode: "auto" as ResearchMode,
        agentId: "agy",
        compact: true,
        skills: ALL_16_SKILLS,
        "onUpdate:modelValue": (val: string) => wrapper.setProps({ modelValue: val }),
        "onUpdate:skillId": (val: string | null) => wrapper.setProps({ skillId: val }),
        "onUpdate:mode": (val: ResearchMode) => wrapper.setProps({ mode: val }),
      },
    });
    mountedWrappers.push(wrapper);
    await nextTick();

    const form = wrapper.find('[data-testid="new-research-form"]');
    const trigger = wrapper.find('[data-testid="skill-slash-trigger"]');
    const textarea = wrapper.find('[data-testid="research-prompt-input"]');
    const settingsContainer = wrapper.find('[data-testid="advanced-research-settings"]');
    const settingsBtn = settingsContainer.find("button");
    const toolbarLeft = () => wrapper.find('[data-testid="composer-toolbar-left"]');

    // Compact single-line pill without skill chip, plan mode chip, or error
    expect(form.classes()).toContain("rounded-full");
    expect(form.classes()).toContain("min-h-[52px]");
    expect(trigger.attributes("title")).toBe("选择研究模板 (/)");
    expect(wrapper.find('[data-testid="active-plan-mode-chip"]').exists()).toBe(false);
    expect(settingsContainer.find('[data-testid="mode-toggle-group"]').exists()).toBe(true);

    // Open settings popover to verify mode toggle labels and switch to plan mode
    await settingsBtn.trigger("click");
    await nextTick();
    expect(settingsBtn.attributes("aria-expanded")).toBe("true");
    expect(wrapper.find('[data-testid="mode-toggle-auto"]').text()).toContain("直接研究");
    expect(wrapper.find('[data-testid="mode-toggle-plan"]').text()).toContain("先出计划");

    await wrapper.find('[data-testid="mode-toggle-plan"]').trigger("click");
    await settingsBtn.trigger("click");
    await nextTick();
    expect(settingsBtn.attributes("aria-expanded")).toBe("false");
    expect(toolbarLeft().find('[data-testid="active-plan-mode-chip"]').exists()).toBe(false);
    expect(toolbarLeft().find('[data-testid="mode-toggle-plan"]').attributes("aria-pressed")).toBe(
      "true",
    );
    expect(toolbarLeft().find('[data-testid="skill-slash-trigger"]').exists()).toBe(true);
    expect(form.classes()).toContain("rounded-[24px]");
    expect(form.classes()).not.toContain("rounded-full");
    expect(textarea.classes()).toContain("min-h-[36px]");

    // Clicking mode-toggle-auto returns to auto and compact pill
    await toolbarLeft().find('[data-testid="mode-toggle-auto"]').trigger("click");
    await nextTick();
    expect(wrapper.props("mode")).toBe("auto");
    expect(wrapper.find('[data-testid="active-plan-mode-chip"]').exists()).toBe(false);
    expect(form.classes()).toContain("rounded-full");

    expect(wrapper.find('[data-testid="start-research-btn"]').classes()).toContain("h-8");
    expect(wrapper.find('[data-testid="start-research-btn"]').classes()).toContain("w-8");
    expect(wrapper.find('[data-testid="start-research-btn"]').classes()).toContain("rounded-full");

    // Multiline input transitions compact pill to rounded-[24px] and back when cleared
    await textarea.setValue("第一行\n第二行");
    await nextTick();
    expect(form.classes()).toContain("rounded-[24px]");
    expect(form.classes()).not.toContain("rounded-full");

    await textarea.setValue("");
    await nextTick();
    expect(form.classes()).toContain("rounded-full");

    // Active skill chip stays inline in bottom toolbar and transitions compact pill to rounded-[24px]
    await wrapper.setProps({ skillId: "dcf-valuation" });
    await nextTick();
    expect(form.classes()).toContain("rounded-[24px]");
    const skillChip = toolbarLeft().find('[data-testid="selected-skill-chip"]');
    expect(skillChip.exists()).toBe(true);
    expect(skillChip.classes()).toContain("h-7");
    await wrapper.find('[data-testid="clear-skill-btn"]').trigger("click");
    await nextTick();
    expect(form.classes()).toContain("rounded-full");

    // Error transitions compact pill to rounded-[24px] and back when cleared
    await wrapper.setProps({ error: "请输入有效问题" });
    await nextTick();
    expect(form.classes()).toContain("rounded-[24px]");
    await wrapper.setProps({ error: null });
    await nextTick();
    expect(form.classes()).toContain("rounded-full");

    // Non-compact home composer uses rounded-[24px] card with min-h-[48px] textarea
    await wrapper.setProps({ compact: false, showTickerInput: true });
    await nextTick();
    expect(form.classes()).toContain("rounded-[24px]");
    expect(textarea.classes()).toContain("min-h-[48px]");
    expect(toolbarLeft().find('[data-testid="research-ticker-input"]').exists()).toBe(true);
  });

  function createMemoryAppRouter() {
    const EmptyView = defineComponent({ name: "EmptyRouteView", render: () => h("span") });
    return createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/", name: "home", component: EmptyView },
        { path: "/sessions/:id", name: "session", component: EmptyView },
        { path: "/settings/:tab(acp|mcp|appearance)", name: "settings", component: EmptyView },
      ],
    });
  }

  function createBasicAppFetch(
    onSessionGet?: (id: string) => void,
    onSessionCreate?: (body: Record<string, unknown>) => void,
  ) {
    const sessionDetail = {
      session: {
        id: "sess_1",
        title: "AAPL 深度分析",
        ticker: "AAPL",
        status: "COMPLETED",
        preferredAgent: "agy",
        createdAt: "2026-12-19T09:50:00Z",
        updatedAt: "2026-12-19T10:00:00Z",
      },
      turns: [
        {
          id: "turn_1",
          sessionId: "sess_1",
          turnIndex: 1,
          prompt: "分析 AAPL",
          mode: "auto",
          agentId: "agy",
          skillId: "full-analysis",
          status: "COMPLETED",
          report: {
            schemaVersion: 1,
            sessionId: "sess_1",
            title: "AAPL 深度分析",
            markdown: "## 核心结论\n\nAAPL 现金流稳健 [ev_11111111]。",
            frozenEvidence: [makeEvidence({ sessionId: "sess_1" })],
            audit: {
              validCitations: ["ev_11111111"],
              missingCitations: [],
              unusedEvidenceIds: [],
            },
            generatedAt: "2026-12-19T10:00:00Z",
          },
          createdAt: "2026-12-19T09:50:00Z",
          completedAt: "2026-12-19T10:00:00Z",
        },
      ],
      events: [],
      evidence: [makeEvidence({ sessionId: "sess_1" })],
      report: {
        schemaVersion: 1,
        sessionId: "sess_1",
        title: "AAPL 深度分析",
        markdown: "## 核心结论\n\nAAPL 现金流稳健 [ev_11111111]。",
        frozenEvidence: [makeEvidence({ sessionId: "sess_1" })],
        audit: {
          validCitations: ["ev_11111111"],
          missingCitations: [],
          unusedEvidenceIds: [],
        },
        generatedAt: "2026-12-19T10:00:00Z",
      },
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
            agents: [{ id: "agy", name: "Antigravity", available: true, command: "agy" }],
            datasources: { yahoo: true, longport: { configured: false } },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/datasources")) {
        return new Response(JSON.stringify({ yahoo: { enabled: true } }), { status: 200 });
      }
      if (url.endsWith("/api/skills")) {
        return new Response(JSON.stringify({ skills: ALL_16_SKILLS }), { status: 200 });
      }
      if (url.endsWith("/api/portfolio")) {
        return new Response(
          JSON.stringify({
            connectorId: "longport",
            connectorName: "Longbridge",
            connected: false,
            portfolioSupported: true,
            syncedAt: "2026-12-19T10:00:00Z",
            positions: [],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/sessions") && method === "GET") {
        return new Response(JSON.stringify({ sessions: [sessionDetail.session] }), { status: 200 });
      }
      if (url.endsWith("/api/sessions") && method === "POST") {
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        onSessionCreate?.(body);
        return new Response(
          JSON.stringify({
            session: {
              id: "sess_created_1",
              title: "新建研究",
              ticker: typeof body.ticker === "string" ? body.ticker : null,
              status: "RUNNING",
              preferredAgent: "agy",
              createdAt: "2026-12-19T10:05:00Z",
              updatedAt: "2026-12-19T10:05:00Z",
            },
            turn: {
              id: "turn_created_1",
              sessionId: "sess_created_1",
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
      const match = url.match(/\/api\/sessions\/([^/?]+)$/);
      if (match?.[1] && method === "GET") {
        onSessionGet?.(match[1]);
        return new Response(JSON.stringify(sessionDetail), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });
  }

  it("TC-F4-01 & TC-F4-02: visiting '/' opens clean home without restoring sessionStorage; '/sessions/:id' restores session", async () => {
    class StubWs implements BridgeWebSocket {
      readyState = 1;
      send(): void {}
      close(): void {}
    }

    // TC-F4-01: "/" with persisted sessionStorage does NOT auto-load sess_1
    window.sessionStorage.setItem("anchor.activeSessionId", "sess_1");
    const loadedIdsHome: string[] = [];
    useBridgeClient({
      fetchImpl: createBasicAppFetch((id) => loadedIdsHome.push(id)),
      WebSocketImpl: StubWs as unknown as WebSocketConstructor,
      autoReconnect: false,
    });
    const homeRouter = createMemoryAppRouter();
    await homeRouter.push("/");
    await homeRouter.isReady();

    const homeApp = mount(App, { global: { plugins: [homeRouter] } });
    mountedWrappers.push(homeApp);
    await vi.waitFor(() =>
      expect(homeApp.find('[data-testid="quick-examples"]').exists()).toBe(true),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(loadedIdsHome).toEqual([]);
    expect(homeApp.find('[data-testid="research-home"]').exists()).toBe(true);

    homeApp.unmount();
    mountedWrappers.pop();
    resetBridgeClient();

    // TC-F4-02: "/sessions/sess_1" restores sess_1
    const loadedIdsSession: string[] = [];
    useBridgeClient({
      fetchImpl: createBasicAppFetch((id) => loadedIdsSession.push(id)),
      WebSocketImpl: StubWs as unknown as WebSocketConstructor,
      autoReconnect: false,
    });
    const sessionRouter = createMemoryAppRouter();
    await sessionRouter.push("/sessions/sess_1");
    await sessionRouter.isReady();

    const sessionApp = mount(App, { global: { plugins: [sessionRouter] } });
    mountedWrappers.push(sessionApp);
    await vi.waitFor(() => expect(loadedIdsSession).toContain("sess_1"));
    await vi.waitFor(() =>
      expect(sessionApp.find('[data-testid="report-view"]').exists()).toBe(true),
    );
    window.sessionStorage.removeItem("anchor.activeSessionId");
  });

  it("TC-F5-01 ~ TC-F5-04: home 6 quick examples include 2 novice plain-language cards and reset on non-novice / goHome / createSession", async () => {
    class StubWs implements BridgeWebSocket {
      readyState = 1;
      send(): void {}
      close(): void {}
    }

    // TC-F5-04 part 1: ChatComposer controlled v-model:plainLanguage emits update:plainLanguage
    const emittedPlain: boolean[] = [];
    const composer = mount(ChatComposer, {
      props: {
        modelValue: "测试问题",
        plainLanguage: false,
        "onUpdate:plainLanguage": (val: boolean) => {
          emittedPlain.push(val);
          void composer.setProps({ plainLanguage: val });
        },
      },
    });
    mountedWrappers.push(composer);
    const controlledToggle = composer.get('[data-testid="plain-language-toggle"]');
    expect(controlledToggle.attributes("aria-pressed")).toBe("false");
    await controlledToggle.trigger("click");
    await nextTick();
    expect(emittedPlain).toEqual([true]);
    expect(controlledToggle.attributes("aria-pressed")).toBe("true");

    // Full App integration for TC-F5-01 ~ TC-F5-04
    const createdPayloads: Array<Record<string, unknown>> = [];
    useBridgeClient({
      fetchImpl: createBasicAppFetch(undefined, (body) => createdPayloads.push(body)),
      WebSocketImpl: StubWs as unknown as WebSocketConstructor,
      autoReconnect: false,
    });
    const router = createMemoryAppRouter();
    await router.push("/");
    await router.isReady();

    const app = mount(App, { global: { plugins: [router] } });
    mountedWrappers.push(app);
    await vi.waitFor(() => expect(app.find('[data-testid="quick-examples"]').exists()).toBe(true));

    // TC-F5-01: 6 cards total, [2] and [3] are novice ("新手入门")
    for (let i = 0; i < 6; i += 1) {
      expect(app.find(`[data-testid="quick-example-${i}"]`).exists()).toBe(true);
    }
    expect(app.find('[data-testid="quick-example-6"]').exists()).toBe(false);
    expect(app.get('[data-testid="quick-example-2"]').text()).toContain("新手入门");
    expect(app.get('[data-testid="quick-example-3"]').text()).toContain("新手入门");

    // TC-F5-02: clicking quick-example-2 populates prompt, NVDA ticker, risk-assessment skill, and enables plainLanguage
    await app.get('[data-testid="quick-example-2"]').trigger("click");
    await nextTick();
    const promptInput = app.get<HTMLTextAreaElement>('[data-testid="research-prompt-input"]');
    const tickerInput = app.get<HTMLInputElement>('[data-testid="research-ticker-input"]');
    expect(promptInput.element.value).toContain("3 万元");
    expect(tickerInput.element.value).toBe("NVDA");
    expect(app.get('[data-testid="selected-skill-chip"]').text()).toContain("风险评估");
    expect(app.get('[data-testid="plain-language-toggle"]').attributes("aria-pressed")).toBe(
      "true",
    );

    // TC-F5-03: clicking quick-example-0 resets plainLanguage to false
    await app.get('[data-testid="quick-example-0"]').trigger("click");
    await nextTick();
    expect(app.get('[data-testid="plain-language-toggle"]').attributes("aria-pressed")).toBe(
      "false",
    );

    // TC-F5-04 part 2: submit novice example -> createSession succeeds -> returning home resets plainLanguage to false
    await app.get('[data-testid="quick-example-3"]').trigger("click");
    await nextTick();
    expect(app.get('[data-testid="plain-language-toggle"]').attributes("aria-pressed")).toBe(
      "true",
    );
    await app.get('[data-testid="new-research-form"]').trigger("submit");
    await vi.waitFor(() => expect(createdPayloads.length).toBe(1));
    expect(createdPayloads[0]?.plainLanguage).toBe(true);
    expect(createdPayloads[0]?.skillId).toBe("company-snapshot");

    // Navigate back home via sidebar new-research button -> plainLanguage is reset to false
    await app.get('[data-testid="new-research-btn"]').trigger("click");
    await vi.waitFor(() => expect(app.find('[data-testid="research-home"]').exists()).toBe(true));
    expect(app.get('[data-testid="plain-language-toggle"]').attributes("aria-pressed")).toBe(
      "false",
    );
  });
});

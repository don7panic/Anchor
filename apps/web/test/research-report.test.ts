import type {
  EvidenceRecord,
  MarketSnapshot,
  ReportBundle,
  ResearchOverview,
  SessionTurn,
} from "@anchor/shared";
// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";

const chartMocks = vi.hoisted(() => {
  const applyOptions = vi.fn();
  const timeScale = {
    setVisibleLogicalRange: vi.fn(),
    fitContent: vi.fn(),
  };
  const series = {
    applyOptions: vi.fn(),
    setData: vi.fn(),
  };
  const chart = {
    applyOptions,
    addSeries: vi.fn(() => series),
    subscribeCrosshairMove: vi.fn(),
    unsubscribeCrosshairMove: vi.fn(),
    timeScale: vi.fn(() => timeScale),
    remove: vi.fn(),
  };
  const createChart = vi.fn(() => chart);
  return { applyOptions, chart, createChart, series, timeScale };
});

vi.mock("lightweight-charts", () => ({
  AreaSeries: "AreaSeries",
  ColorType: { Solid: "solid" },
  CrosshairMode: { Normal: 0 },
  createChart: chartMocks.createChart,
}));

import ConversationTurn from "../src/components/ConversationTurn.vue";
import PriceChart from "../src/components/PriceChart.vue";
import ReportReader from "../src/components/ReportReader.vue";
import {
  type History,
  researchReportView,
  selectMarketHistory,
} from "../src/utils/adapters/research-report";

const date = "2026-12-19T12:00:00Z";
const qid = "ev_11111111";
const hid = "ev_22222222";
const sid = "ev_33333333";
const gap = "ev_44444444";
function evidence(
  id: string,
  kind: EvidenceRecord["kind"] = "data",
  source = "yahoo:quote",
): EvidenceRecord {
  return {
    evidenceId: id,
    sessionId: "s1",
    kind,
    source,
    title: source,
    asOf: date,
    summary: "Frozen evidence",
    rawPayload: {},
    contentHash: id,
    createdAt: date,
  };
}
const quote: MarketSnapshot = {
  kind: "quote",
  symbol: "AAPL",
  currency: "USD",
  asOf: date,
  evidenceId: qid,
  name: "Apple Inc.",
  quote: {
    price: 228.5,
    marketCap: 0,
    changePercent: 0,
    trailingPE: 28.4,
    fiftyTwoWeekLow: 155,
    fiftyTwoWeekHigh: 250,
  },
};
const history: MarketSnapshot = {
  kind: "history",
  symbol: "AAPL",
  currency: "USD",
  asOf: date,
  evidenceId: hid,
  series: [{ date: "2026-12-19", close: 228.5 }],
};
function bundle(): ReportBundle {
  return {
    schemaVersion: 1,
    sessionId: "s1",
    title: "研究报告",
    markdown: "完整研报 [ev_11111111] [ev_22222222] [ev_33333333] [ev_44444444]",
    frozenEvidence: [
      evidence(qid),
      evidence(hid, "data", "yahoo:price_history"),
      evidence(sid, "agent_report", "specialist:equity"),
      evidence(gap, "data_gap"),
    ],
    audit: { validCitations: [qid, hid, sid, gap], unusedEvidenceIds: [], missingCitations: [] },
    marketSnapshots: [quote, history],
    researchOverview: {
      version: 1,
      verdict: {
        rating: "hold",
        summary: "估值偏高",
        evidenceIds: [qid],
        positionPct: 0,
        confidence: 0,
        theses: [{ text: "估值观察", evidenceIds: [qid] }],
        risks: [{ text: "回撤风险", evidenceIds: [hid] }],
        thesisKillers: [{ text: "假设改变", evidenceIds: [qid] }],
      },
      analyses: [
        {
          dimension: "fundamentals",
          specialistRole: "equity",
          stance: "neutral",
          summary: "估值指标观察",
          evidenceIds: [qid, sid],
          metrics: [{ label: "trailingPE", value: 28.4, unit: "x", asOf: date, evidenceId: qid }],
        },
      ],
    },
  };
}
const stubs = { PriceChart: true };
describe("AR-08 empty overview fallback", () => {
  const emptyOverviews: ResearchOverview[] = [
    { version: 1 },
    {
      version: 1,
      analyses: [],
      debate: { bullCase: [], bearCase: [], contentionPoints: [] },
      riskExecution: { scenarios: [], rules: [] },
    },
    {
      version: 1,
      verdict: { summary: "<script>hidden</script>", evidenceIds: [qid] },
      analyses: [{ dimension: "technical", summary: "<b></b>", evidenceIds: [qid] }],
      riskExecution: { scenarios: [], riskMetricRefs: [hid] },
    },
    {
      version: 1,
      verdict: { summary: "未核验结论", evidenceIds: [gap] },
      analyses: [{ dimension: "technical", summary: "未引用分析", evidenceIds: ["ev_deadbeef"] }],
      debate: {
        bullCase: [{ text: "缺口论据", evidenceIds: [gap] }],
        bearCase: [],
        synthesis: { text: "未引用综合", evidenceIds: ["ev_deadbeef"] },
      },
      riskExecution: {
        scenarios: [{ profile: "balanced", assumptions: "缺口假设", evidenceIds: [gap] }],
        rules: [{ text: "未引用规则", evidenceIds: ["ev_deadbeef"] }],
        riskMetricRefs: [sid, gap],
      },
    },
  ];
  it.each(emptyOverviews)("keeps Markdown and audited market data visible for %j", (overview) => {
    const b = { ...bundle(), researchOverview: overview };
    b.marketSnapshots?.push({ ...quote, symbol: "FAKE", evidenceId: gap });
    const view = researchReportView(b, { ticker: "AAPL" });
    expect(view.structured).toBe(false);
    expect(view.markets).toEqual([
      { symbol: "AAPL", currency: "USD", quote, histories: [history] },
    ]);
    const w = mount(ReportReader, { props: { bundle: b, ticker: "AAPL" }, global: { stubs } });
    expect(w.get('[data-testid="report-body"]').isVisible()).toBe(true);
    expect(w.get('[data-testid="report-body"]').text()).toContain("完整研报");
    expect(w.find('[data-testid="report-view-tabs"]').exists()).toBe(false);
    expect(w.find('[data-testid="executive-verdict"]').exists()).toBe(false);
    expect(w.get('[data-testid="ticker-price"]').text()).toContain("228.50");
    expect(w.get('[data-testid="frozen-market-history"]').exists()).toBe(true);
    expect(w.get('[data-testid="ticker-header"]').text()).not.toContain("FAKE");
    w.unmount();
  });

  it.each<ResearchOverview>([
    { version: 1, verdict: { summary: "部分结论", evidenceIds: [qid] } },
    { version: 1, analyses: [{ dimension: "technical", summary: "观察", evidenceIds: [qid] }] },
    {
      version: 1,
      debate: { bullCase: [], bearCase: [], synthesis: { text: "观察", evidenceIds: [qid] } },
    },
    {
      version: 1,
      riskExecution: { scenarios: [], rules: [{ text: "重新评估", evidenceIds: [qid] }] },
    },
    {
      version: 1,
      riskExecution: {
        scenarios: [{ profile: "balanced", assumptions: "等待信号", evidenceIds: [qid] }],
      },
    },
  ])("keeps supported partial modules structured for %j", (overview) => {
    expect(researchReportView({ ...bundle(), researchOverview: overview }).structured).toBe(true);
  });

  it("reopens the body when the report changes to a version-only overview", async () => {
    const w = mount(ReportReader, { props: { bundle: bundle() }, global: { stubs } });
    expect(w.find('[data-testid="report-body"]').exists()).toBe(false);
    await w.setProps({ bundle: { ...bundle(), researchOverview: { version: 1 } } });
    expect(w.get('[data-testid="report-body"]').isVisible()).toBe(true);
    expect(w.find('[data-testid="report-view-tabs"]').exists()).toBe(false);
    w.unmount();
  });

  it("renders the verified nested risk and RSI values through the report reader", async () => {
    const b = bundle();
    const riskId = "ev_dddd3333";
    const rsiId = "ev_eeee4444";
    addRecord(b, {
      ...evidence(riskId, "compute", "quant:risk"),
      rawPayload: { from: "2026-10-01", to: "2026-12-18", max_drawdown: { depth_pct: -8.92 } },
    });
    addRecord(b, {
      ...evidence(rsiId, "compute", "quant:indicators"),
      rawPayload: { from: "2026-10-01", to: "2026-12-18" },
    });
    b.researchOverview = {
      version: 1,
      analyses: [
        {
          dimension: "technical",
          summary: "技术指标",
          evidenceIds: [riskId, rsiId],
          metrics: [
            { label: "depth_pct", value: -8.92, unit: "%", asOf: date, evidenceId: riskId },
            {
              label: "rsi_14",
              value: 45.17463878739888,
              unit: "pure",
              asOf: date,
              evidenceId: rsiId,
            },
          ],
        },
      ],
    };
    const w = mount(ReportReader, { props: { bundle: b }, global: { stubs } });
    const analysis = w.get('[data-testid="analysis-technical"]');
    await analysis.get("button").trigger("click");
    expect(analysis.findAll('[data-testid="analysis-metric"]')).toHaveLength(2);
    expect(analysis.text()).toContain("-8.92%");
    expect(analysis.text()).toContain("45.17");
    await analysis.get('[data-testid="overview-reference-6"]').trigger("click");
    expect(w.emitted("selectCitation")?.[0]?.[0]).toMatchObject({
      source: { evidenceId: rsiId },
      evidence: { evidenceId: rsiId },
    });
    w.unmount();
  });
});
describe("AR-04 R03 research report", () => {
  it("renders verdict and frozen market overview first, zero values and detail references", async () => {
    const wrapper = mount(ReportReader, {
      props: {
        bundle: bundle(),
        ticker: "AAPL",
        specialists: [
          {
            subRunId: "sub",
            agent: "equity",
            label: "Equity",
            brief: "",
            status: "completed",
            seq: 1,
            updatedAt: date,
          },
        ],
      },
      global: { stubs },
      attachTo: document.body,
    });
    expect(wrapper.get('[data-testid="verdict-rating"]').text()).toBe("持有");
    expect(wrapper.get('[data-testid="verdict-confidence"]').text()).toBe("0%");
    expect(wrapper.get('[data-testid="verdict-position"]').text()).toBe("0%");
    expect(wrapper.get('[data-testid="ticker-header"]').text()).toContain("Apple Inc.");
    expect(wrapper.get('[data-testid="ticker-header"]').text()).toContain("28.4×");
    expect(wrapper.get('[data-testid="ticker-header"]').text()).toContain("0.00%");
    expect(wrapper.find('[data-testid="analysis-news"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="analysts-uncovered-note"]').text()).toBe(
      "未覆盖维度：技术面、新闻与事件、市场情绪",
    );
    expect(wrapper.get('[data-testid="analyst-specialist-coverage"]').text()).toContain(
      "基本面研究 · 已完成",
    );
    expect(wrapper.find('[data-testid="report-body"]').exists()).toBe(false);
    await wrapper
      .get('[data-testid="executive-verdict"] [data-testid="overview-reference-1"]')
      .trigger("click");
    expect(wrapper.emitted("selectCitation")?.[0]?.[0]).toMatchObject({
      source: { n: 1, evidenceId: qid },
      evidence: { evidenceId: qid },
    });
    await wrapper.get('[data-testid="analysis-fundamentals"] button').trigger("click");
    await vi.waitFor(() =>
      expect(wrapper.get('[data-testid="analysis-fundamentals"]').text()).toContain("28.4×"),
    );
    await wrapper.get('[data-testid="report-tab-full"]').trigger("click");
    expect(wrapper.get('[data-testid="report-tab-full"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.get('[data-testid="report-body"]').isVisible()).toBe(true);
    expect(wrapper.get('[data-testid="report-body"]').text()).toContain("完整研报");
    wrapper.unmount();
  });
  it("keeps legacy and plan body visible, hides missing sparse fields and empty sections", () => {
    const old = bundle();
    old.researchOverview = undefined;
    old.marketSnapshots = undefined;
    for (const props of [{ bundle: old }, { bundle: bundle(), plan: true }]) {
      const w = mount(ReportReader, { props, global: { stubs } });
      expect(w.find('[data-testid="report-body"]').exists()).toBe(true);
      expect(w.find('[data-testid="executive-verdict"]').exists()).toBe(false);
      expect(w.find('[data-testid="ticker-header"]').exists()).toBe(false);
      w.unmount();
    }
    const sparse = bundle();
    sparse.researchOverview = { version: 1, verdict: { summary: "部分研判", evidenceIds: [qid] } };
    const w = mount(ReportReader, { props: { bundle: sparse }, global: { stubs } });
    expect(w.get('[data-testid="verdict-summary"]').text()).toContain("部分研判");
    expect(w.find('[data-testid="verdict-rating"]').exists()).toBe(false);
    expect(w.find('[data-testid="verdict-confidence"]').exists()).toBe(false);
    expect(w.find('[data-testid="verdict-position"]').exists()).toBe(false);
    expect(w.get('[data-testid="executive-verdict"]').text()).not.toContain("未覆盖");
    expect(w.find('[data-testid="analysts-overview"]').exists()).toBe(false);
    w.unmount();
  });
  it("groups actual symbols/currencies, excludes inadmissible sources, and never treats portfolio as a single stock", () => {
    const b = bundle();
    b.marketSnapshots = [
      quote,
      history,
      { ...quote, symbol: "MSFT", currency: "HKD", evidenceId: sid },
      { ...quote, symbol: "FAKE", evidenceId: gap },
    ];
    expect(researchReportView(b, { ticker: "AAPL" }).markets).toEqual([
      { symbol: "AAPL", currency: "USD", quote, histories: [history] },
    ]);
    expect(researchReportView(b, { portfolio: true, ticker: "AAPL" }).singleSymbol).toBe(false);
    expect(researchReportView(b, { ticker: "MSFT" }).singleSymbol).toBe(false);
    const other = "ev_55555555";
    b.frozenEvidence.push(evidence(other));
    b.markdown += " [ev_55555555]";
    b.audit.validCitations.push(other);
    b.marketSnapshots.push({ ...quote, symbol: "MSFT", currency: "HKD", evidenceId: other });
    expect(researchReportView(b).markets.map((m) => [m.symbol, m.currency])).toEqual([
      ["AAPL", "USD"],
      ["MSFT", "HKD"],
    ]);
    expect(researchReportView(b).singleSymbol).toBe(false);
    b.frozenEvidence[0] = { ...evidence(qid), sessionId: "other" };
    expect(researchReportView(b).verdict).toBeUndefined();
    expect(researchReportView(b).markets[0]?.quote).toBeUndefined();
  });
});

function addRecord(b: ReportBundle, record: EvidenceRecord) {
  b.frozenEvidence.push(record);
  b.audit.validCitations.push(record.evidenceId);
  b.markdown += ` [${record.evidenceId}]`;
}

it("chooses the best single frozen history per period independent of input order", () => {
  const dates = Array.from({ length: 301 }, (_, index) =>
    new Date(Date.UTC(2026, 11, 19 - 300 + index)).toISOString().slice(0, 10),
  );
  const short: History = {
    ...history,
    series: dates.slice(-31).map((date) => ({ date, close: 100 })),
  };
  const long: History = {
    ...history,
    evidenceId: "ev_55555555",
    series: dates.filter((_, i) => i % 2 === 0).map((date) => ({ date, close: 200 })),
  };
  const sparse: History = {
    ...long,
    evidenceId: "ev_66666666",
    series: long.series.filter((_, i) => i === 0 || i === long.series.length - 1),
  };
  expect(selectMarketHistory([short, sparse, long], "1Y")).toBe(long);
  expect(selectMarketHistory([long, sparse, short], "1M")).toBe(short);
  expect(selectMarketHistory([sparse, short, long], "3M")).toBe(long);
  expect(selectMarketHistory([sparse, long, short], "1Y")).toBe(long);
});

it("renders cross-symbol quote, unattributed data, and compute input context without session ticker fallback", async () => {
  const b = bundle();
  const msft = "ev_55555555";
  const financialReport = "ev_66666666";
  const calc = "ev_77777777";
  const partialCalc = "ev_88888888";
  addRecord(b, evidence(msft));
  b.marketSnapshots?.push({ ...quote, symbol: "MSFT", evidenceId: msft });
  addRecord(b, {
    ...evidence(financialReport, "data", "longport:financial_report"),
    title: "Longbridge Financial Report: AAPL",
    rawPayload: {
      ticker: "AAPL",
      currency: "USD",
      revenue: 100,
    },
  });
  addRecord(b, {
    ...evidence(calc, "compute", "quant:correlation"),
    rawPayload: {
      inputEvidenceIds: [qid, msft],
      correlation: 0.5,
      from: "2026-01-01",
      to: "2026-12-19",
    },
  });
  addRecord(b, {
    ...evidence(partialCalc, "compute", "quant:correlation"),
    rawPayload: {
      inputEvidenceIds: [qid, financialReport],
      correlation: 0.25,
      from: "2026-01-01",
      to: "2026-12-19",
    },
  });
  const analysis = b.researchOverview?.analyses?.[0];
  if (!analysis) throw new Error("missing fixture analysis");
  analysis.metrics?.push(
    { label: "trailingPE", value: 28.4, unit: "x", asOf: date, evidenceId: msft },
    { label: "revenue", value: 100, unit: "USD", asOf: "2026-09-26", evidenceId: financialReport },
    { label: "correlation", value: 0.5, unit: "pure", asOf: date, evidenceId: calc },
    { label: "correlation", value: 0.25, unit: "pure", asOf: date, evidenceId: partialCalc },
  );
  const wrapper = mount(ReportReader, {
    props: { bundle: b, ticker: "AAPL", portfolio: true },
    global: { stubs },
  });
  await wrapper.get('[data-testid="analysis-fundamentals"] button').trigger("click");
  const rows = wrapper.findAll('[data-testid="analysis-metric"]').map((row) => row.text());
  expect(rows[0]).toContain("标的 AAPL");
  expect(rows[1]).toContain("标的 MSFT");
  expect(rows[2]).toContain("标的 未确认");
  expect(rows[2]).toContain("数据截止 2026-09-26");
  expect(rows[2]).not.toContain("标的 AAPL");
  expect(rows[3]).toContain("标的 未确认 · 输入标的 AAPL / MSFT");
  expect(rows[3]).toContain("2026-01-01 — 2026-12-19");
  expect(rows[4]).toContain("标的 未确认 · 输入标的 AAPL / 部分未确认");
  expect(rows[4]).toContain("2026-01-01 — 2026-12-19");
  wrapper.unmount();
});

describe("AR-05 R04 debate and risk execution", () => {
  const rid = "ev_aaaaaaaa";
  function riskBundle() {
    const b = bundle();
    b.marketSnapshots = [
      quote,
      {
        ...history,
        series: [
          { date: "2026-01-01", close: 100 },
          { date: "2026-12-19", close: 87.5 },
        ],
      },
    ];
    addRecord(b, {
      ...evidence(rid, "compute", "quant:risk"),
      rawPayload: {
        from: "2026-01-01",
        to: "2026-12-19",
        inputEvidenceIds: [hid],
        riskPriceHistoryEvidenceId: hid,
        max_drawdown: { depth_pct: -12.5 },
        volatility_pct: 20,
        var_95_1d_pct: 0,
      },
    });
    const overview = b.researchOverview;
    if (!overview) throw new Error("missing fixture");
    overview.debate = {
      bullCase: [{ text: "趋势支持", evidenceIds: [hid] }],
      bearCase: [{ text: "估值压力", evidenceIds: [qid] }],
      contentionPoints: [{ text: "增长与估值", evidenceIds: [qid, hid] }],
      synthesis: { text: "保持观察", evidenceIds: [qid] },
    };
    overview.riskExecution = {
      scenarios: [
        {
          profile: "balanced",
          positionPct: 5,
          stopPrice: 210,
          stopPriceCurrency: "USD",
          drawdownPct: 8,
          assumptions: "估值稳定",
          evidenceIds: [qid],
        },
        {
          profile: "aggressive",
          positionPct: 10,
          stopPrice: 190,
          stopPriceCurrency: "HKD",
          drawdownPct: 15,
          assumptions: "趋势延续",
          evidenceIds: [hid],
        },
        {
          profile: "conservative",
          positionPct: 0,
          stopPrice: null,
          drawdownPct: 0,
          assumptions: "等待信号",
          evidenceIds: [qid],
        },
      ],
      rules: [{ text: "失效时重新评估", evidenceIds: [rid] }],
      riskMetricRefs: [rid, hid],
    };
    return b;
  }
  it("renders full symmetric claims, three scenarios, historical observations and references", async () => {
    const w = mount(ReportReader, { props: { bundle: riskBundle() }, global: { stubs } });
    const debate = w.get('[data-testid="bull-bear-debate"]');
    const risk = w.get('[data-testid="risk-execution-panel"]');
    expect(debate.get('[data-testid="bull-case"]').text()).toContain("趋势支持");
    expect(debate.get('[data-testid="bear-case"]').text()).toContain("估值压力");
    expect(debate.get('[data-testid="debate-contention"]').text()).toContain("增长与估值");
    expect(debate.get('[data-testid="debate-synthesis"]').text()).toContain("保持观察");
    expect(debate.text()).not.toMatch(/完整辩论|轮次/);
    const aggressive = risk.get('[data-testid="risk-aggressive"]');
    expect(aggressive.get('[data-testid="risk-position"]').text()).toBe("10%");
    expect(aggressive.get('[data-testid="risk-stop-price"]').text()).toContain("HKD");
    expect(aggressive.get('[data-testid="risk-drawdown"]').text()).toBe("15%");
    expect(risk.get('[data-testid="risk-balanced"]').text()).toContain("USD");
    const conservative = risk.get('[data-testid="risk-conservative"]');
    expect(conservative.get('[data-testid="risk-position"]').text()).toBe("0%");
    expect(conservative.get('[data-testid="risk-drawdown"]').text()).toBe("0%");
    expect(conservative.get('[data-testid="risk-stop-price"]').text()).toBe("未提供");
    const history = risk.get('[data-testid="historical-risk"]');
    expect(history.text()).toContain("-12.5%");
    expect(history.text()).toContain("2026-01-01 — 2026-12-19");
    expect(history.text()).toContain("输入标的 AAPL");
    expect(history.text()).toContain("历史年化波动率20%");
    expect(history.text()).toContain("历史单日 VaR (95%)0%");
    expect(risk.get('[data-testid="execution-rules"]').text()).toContain("失效时重新评估");
    await debate
      .get('[data-testid="bull-case"] [data-testid="overview-reference-2"]')
      .trigger("click");
    await risk
      .get('[data-testid="execution-rules"] [data-testid="overview-reference-5"]')
      .trigger("click");
    expect(w.emitted("selectCitation")).toMatchObject([
      [{ source: { n: 2, evidenceId: hid }, evidence: { evidenceId: hid } }],
      [{ source: { n: 5, evidenceId: rid }, evidence: { evidenceId: rid } }],
    ]);
    expect(w.find('[data-testid="report-body"]').exists()).toBe(false);
    await w.get('[data-testid="report-tab-full"]').trigger("click");
    expect(w.get('[data-testid="report-tab-full"]').attributes("aria-selected")).toBe("true");
    expect(w.get('[data-testid="report-body"]').isVisible()).toBe(true);
    expect(w.get('[data-testid="report-body"]').text()).toContain("完整研报");
    w.unmount();
  });
  it("preserves comparison operators and renders markup as inert text", () => {
    const b = riskBundle();
    const overview = b.researchOverview;
    if (!overview?.debate || !overview.riskExecution) throw new Error("missing fixture");
    const rule = "收盘价<MA20 时减仓，收盘价>MA20 时复核";
    const markup = '<img src=x onerror="window.__anchorXss=1"><script>alert(1)</script>';
    overview.debate.bullCase = [{ text: rule, evidenceIds: [hid] }];
    overview.debate.bearCase = [{ text: markup, evidenceIds: [qid] }];
    overview.debate.contentionPoints = [{ text: rule, evidenceIds: [qid] }];
    overview.debate.synthesis = { text: rule, evidenceIds: [qid] };
    const scenario = overview.riskExecution.scenarios[0];
    if (!scenario) throw new Error("missing scenario fixture");
    scenario.assumptions = rule;
    overview.riskExecution.rules = [{ text: rule + markup, evidenceIds: [rid] }];
    const w = mount(ReportReader, { props: { bundle: b }, global: { stubs } });
    for (const testId of [
      "bull-case",
      "debate-contention",
      "debate-synthesis",
      "risk-balanced",
      "execution-rules",
    ]) {
      expect(w.get(`[data-testid="${testId}"]`).text()).toContain(rule);
    }
    for (const testId of ["bear-case", "execution-rules"]) {
      const section = w.get(`[data-testid="${testId}"]`);
      expect(section.text()).toContain(markup);
      expect(section.find("img, script").exists()).toBe(false);
    }
    w.unmount();
  });

  it.each([
    { name: "no input IDs", inputIds: undefined, market: true },
    { name: "empty input IDs", inputIds: [], market: true },
    { name: "unknown evidence", inputIds: ["ev_deadbeef"], market: true },
    { name: "unconfirmed market history", inputIds: [hid], market: false },
    { name: "quote only", inputIds: [qid], market: true },
    {
      name: "dates-only history reference without price provenance",
      inputIds: [hid],
      market: true,
    },
    { name: "partially unknown inputs", inputIds: [hid, "ev_deadbeef"], market: true },
  ])("labels $name as an unconfirmed calculation", ({ inputIds, market }) => {
    const b = riskBundle();
    const record = b.frozenEvidence.find((item) => item.evidenceId === rid);
    if (!record) throw new Error("missing risk fixture");
    record.rawPayload = {
      max_drawdown: { depth_pct: -12.5 },
      ...(inputIds !== undefined ? { inputEvidenceIds: inputIds } : {}),
    };
    if (!market) b.marketSnapshots = [quote];
    const view = researchReportView(b);
    expect(view.riskCalculations[0]?.priceHistory).toBeUndefined();
    if (!inputIds?.length || inputIds.some((id) => id === "ev_deadbeef") || !market)
      expect(view.riskCalculations[0]?.metrics[0]?.unknownInputs).toBe(true);
    const w = mount(ReportReader, { props: { bundle: b }, global: { stubs } });
    const risk = w.get('[data-testid="historical-risk"]');
    expect(risk.text()).toContain("输入来源未确认的计算");
    expect(risk.text()).toContain("最大回撤-12.5%");
    expect(risk.text()).not.toMatch(/历史风险指标|历史最大回撤|历史区间/);
    expect(w.get('[data-testid="risk-balanced"] [data-testid="risk-drawdown"]').text()).toBe("8%");
    w.unmount();
  });

  it("requires the recorded price source to resolve to audited frozen history covering the calculation dates", () => {
    for (const mode of ["missing snapshot", "out of range", "uncited history"]) {
      const b = riskBundle();
      if (mode === "missing snapshot") b.marketSnapshots = [quote];
      if (mode === "out of range") b.marketSnapshots = [quote, history];
      if (mode === "uncited history")
        b.audit.validCitations = b.audit.validCitations.filter((id) => id !== hid);
      const view = researchReportView(b);
      expect(view.riskCalculations[0]?.priceHistory, mode).toBeUndefined();
      const w = mount(ReportReader, { props: { bundle: b }, global: { stubs } });
      expect(w.get('[data-testid="risk-unconfirmed-input"]').text()).toBe("输入来源未确认的计算");
      w.unmount();
    }
  });

  it("labels a verified adjusted risk input independently of the provider-close chart", () => {
    const b = riskBundle();
    const record = b.frozenEvidence.find((item) => item.evidenceId === rid);
    const snapshot = b.marketSnapshots?.find((item) => item.kind === "history");
    if (!record || !snapshot || snapshot.kind !== "history")
      throw new Error("missing risk fixture");
    record.rawPayload = {
      ...(record.rawPayload as object),
      priceInputs: [
        {
          evidenceId: hid,
          priceBasis: "split_dividend_adjusted",
          observationCount: 2,
          lastBarStatus: "provisional",
        },
      ],
    };
    snapshot.priceBasis = "provider_close";
    snapshot.adjustedSeries = [
      { date: "2026-01-01", close: 90, status: "final" },
      { date: "2026-12-19", close: 80, status: "provisional" },
    ];
    expect(researchReportView(b).riskCalculations[0]?.priceBasis).toBe("split_dividend_adjusted");
    const w = mount(ReportReader, { props: { bundle: b }, global: { stubs } });
    expect(w.get('[data-testid="historical-risk"]').text()).toContain(
      "分红/拆股复权 · 末日数据暂定",
    );
    w.unmount();
    snapshot.adjustedSeries[1] = { date: "2026-12-19", close: null, status: "provisional" };
    expect(researchReportView(b).riskCalculations[0]?.priceHistory).toBeUndefined();
  });

  it("handles partial and absent modules without empty shells or filling missing suggestions from history", () => {
    const b = riskBundle();
    if (!b.researchOverview) throw new Error("missing fixture");
    b.researchOverview.debate = {
      bullCase: [],
      bearCase: [{ text: "估值压力", evidenceIds: [qid] }],
    };
    b.researchOverview.riskExecution = {
      scenarios: [{ profile: "balanced", assumptions: "观察", evidenceIds: [qid] }],
    };
    const w = mount(ReportReader, { props: { bundle: b }, global: { stubs } });
    expect(w.find('[data-testid="bull-case"]').exists()).toBe(false);
    expect(w.get('[data-testid="bear-case"]').text()).toContain("估值压力");
    expect(w.find('[data-testid="debate-contention"]').exists()).toBe(false);
    expect(w.find('[data-testid="debate-synthesis"]').exists()).toBe(false);
    for (const card of w.findAll(
      '[data-testid="risk-position"], [data-testid="risk-stop-price"], [data-testid="risk-drawdown"]',
    )) {
      expect(card.text()).toBe("未提供");
    }
    expect(w.find('[data-testid="risk-balanced"]').exists()).toBe(true);
    expect(w.find('[data-testid="risk-aggressive"]').exists()).toBe(false);
    expect(w.find('[data-testid="risk-conservative"]').exists()).toBe(false);
    expect(w.find('[data-testid="historical-risk"]').exists()).toBe(false);
    expect(w.find('[data-testid="execution-rules"]').exists()).toBe(false);
    w.unmount();
    const absent = mount(ReportReader, { props: { bundle: bundle() }, global: { stubs } });
    expect(absent.find('[data-testid="bull-bear-debate"]').exists()).toBe(false);
    expect(absent.find('[data-testid="risk-execution-panel"]').exists()).toBe(false);
    absent.unmount();
  });
  it("keeps old and Plan body visible and filters inadmissible references", () => {
    const b = riskBundle();
    for (const props of [
      { bundle: { ...b, researchOverview: undefined } },
      { bundle: b, plan: true },
    ]) {
      const w = mount(ReportReader, { props, global: { stubs } });
      expect(w.find('[data-testid="bull-bear-debate"]').exists()).toBe(false);
      expect(w.find('[data-testid="risk-execution-panel"]').exists()).toBe(false);
      expect(w.get('[data-testid="report-body"]').text()).toContain("完整研报");
      w.unmount();
    }
    if (!b.researchOverview?.debate || !b.researchOverview.riskExecution)
      throw new Error("missing fixture");
    b.researchOverview.debate.bullCase.push({ text: "缺口不可作论据", evidenceIds: [gap] });
    b.researchOverview.debate.bearCase.push({
      text: "未引用不可作论据",
      evidenceIds: ["ev_deadbeef"],
    });
    b.researchOverview.riskExecution.riskMetricRefs?.push(gap, "ev_deadbeef");
    b.frozenEvidence = b.frozenEvidence.map((record) =>
      record.evidenceId === rid ? { ...record, sessionId: "other" } : record,
    );
    const w = mount(ReportReader, { props: { bundle: b }, global: { stubs } });
    const debate = w.get('[data-testid="bull-bear-debate"]');
    expect(debate.text()).not.toContain("缺口不可作论据");
    expect(debate.text()).not.toContain("未引用不可作论据");
    const risk = w.get('[data-testid="risk-execution-panel"]');
    expect(risk.text()).not.toContain("失效时重新评估");
    expect(risk.text()).not.toContain("-12.5%");
    expect(risk.find('[data-testid="overview-reference-4"]').exists()).toBe(false);
    expect(risk.find('[data-testid="overview-reference-5"]').exists()).toBe(false);
    w.unmount();
  });
});

describe("report-view-tabs", () => {
  function makeTurn(overrides: Partial<SessionTurn> = {}): SessionTurn {
    return {
      id: "turn-1",
      sessionId: "s1",
      turnIndex: 1,
      prompt: "分析 AAPL",
      mode: "auto",
      agentId: "codex",
      skillId: null,
      status: "COMPLETED",
      report: bundle(),
      createdAt: date,
      completedAt: date,
      ...overrides,
    };
  }

  it("UT-NEW-01: defaults to overview tab without ready hint when mounted directly", () => {
    const w = mount(ReportReader, { props: { bundle: bundle() }, global: { stubs } });
    expect(w.find('[data-testid="report-view-tabs"]').exists()).toBe(true);
    expect(w.get('[data-testid="report-tab-overview"]').attributes("aria-selected")).toBe("true");
    expect(w.get('[data-testid="report-tab-full"]').attributes("aria-selected")).toBe("false");
    expect(w.get('[data-testid="report-panel-overview"]').isVisible()).toBe(true);
    expect(w.find('[data-testid="report-body"]').exists()).toBe(false);
    expect(w.find('[data-testid="overview-ready-banner"]').exists()).toBe(false);
    expect(w.find('[data-testid="overview-ready-dot"]').exists()).toBe(false);
    w.unmount();
  });

  it("UT-NEW-02: stays on full report with ready hint on live completion and clears hint permanently after opening overview", async () => {
    const w = mount(ReportReader, {
      props: { bundle: bundle(), defaultTab: "report", justCompletedLive: true },
      global: { stubs },
    });
    expect(w.get('[data-testid="report-tab-full"]').attributes("aria-selected")).toBe("true");
    expect(w.get('[data-testid="report-body"]').isVisible()).toBe(true);
    expect(w.find('[data-testid="executive-verdict"]').exists()).toBe(false);
    expect(w.get('[data-testid="overview-ready-banner"]').isVisible()).toBe(true);
    expect(w.get('[data-testid="overview-ready-dot"]').isVisible()).toBe(true);

    await w.get('[data-testid="overview-ready-cta"]').trigger("click");
    expect(w.get('[data-testid="report-tab-overview"]').attributes("aria-selected")).toBe("true");
    expect(w.get('[data-testid="report-panel-overview"]').isVisible()).toBe(true);
    expect(w.get('[data-testid="executive-verdict"]').isVisible()).toBe(true);
    expect(w.find('[data-testid="overview-ready-banner"]').exists()).toBe(false);
    expect(w.find('[data-testid="overview-ready-dot"]').exists()).toBe(false);

    await w.get('[data-testid="report-tab-full"]').trigger("click");
    expect(w.get('[data-testid="report-body"]').isVisible()).toBe(true);
    expect(w.find('[data-testid="overview-ready-banner"]').exists()).toBe(false);
    expect(w.find('[data-testid="overview-ready-dot"]').exists()).toBe(false);
    w.unmount();
  });

  it("UT-NEW-03: switches to full report tab when AnalystsOverview triggers openReport", async () => {
    const w = mount(ReportReader, {
      props: { bundle: bundle() },
      global: { stubs },
      attachTo: document.body,
    });
    await w.get('[data-testid="analysis-fundamentals"] button').trigger("click");
    const openBtn = w
      .get('[data-testid="analysis-fundamentals"]')
      .findAll("button")
      .find((btn) => btn.text().includes("打开完整研报"));
    expect(openBtn).toBeDefined();
    await openBtn?.trigger("click");
    expect(w.get('[data-testid="report-tab-full"]').attributes("aria-selected")).toBe("true");
    expect(w.get('[data-testid="report-body"]').isVisible()).toBe(true);
    const tabEvents = w.emitted("tabChange");
    expect(tabEvents?.at(-1)).toEqual(["report"]);
    w.unmount();
  });

  it("UT-NEW-04: supports ArrowRight, ArrowLeft, End, Home keyboard navigation with focus management", async () => {
    const w = mount(ReportReader, {
      props: { bundle: bundle() },
      global: { stubs },
      attachTo: document.body,
    });
    const overviewBtn = w.get('[data-testid="report-tab-overview"]');
    const fullBtn = w.get('[data-testid="report-tab-full"]');

    (overviewBtn.element as HTMLButtonElement).focus();
    await overviewBtn.trigger("keydown", { key: "ArrowRight" });
    expect(fullBtn.attributes("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(fullBtn.element);
    expect(w.emitted("tabChange")?.at(-1)).toEqual(["report"]);

    await fullBtn.trigger("keydown", { key: "ArrowLeft" });
    expect(overviewBtn.attributes("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(overviewBtn.element);
    expect(w.emitted("tabChange")?.at(-1)).toEqual(["overview"]);

    await overviewBtn.trigger("keydown", { key: "End" });
    expect(fullBtn.attributes("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(fullBtn.element);
    expect(w.emitted("tabChange")?.at(-1)).toEqual(["report"]);

    await fullBtn.trigger("keydown", { key: "Home" });
    expect(overviewBtn.attributes("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(overviewBtn.element);
    expect(w.emitted("tabChange")?.at(-1)).toEqual(["overview"]);
    w.unmount();
  });

  it("UT-NEW-05: mounts both overview and full report during PDF export and restores overview afterward", async () => {
    const w = mount(ReportReader, { props: { bundle: bundle() }, global: { stubs } });
    expect(w.find('[data-testid="report-panel-overview"]').exists()).toBe(true);
    expect(w.find('[data-testid="report-body"]').exists()).toBe(false);

    let bothMountedDuringPrint = false;
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {
      bothMountedDuringPrint =
        w.find('[data-testid="report-panel-overview"]').exists() &&
        w.find('[data-testid="report-body"]').exists();
    });

    try {
      await w.get('[data-testid="export-menu-btn"]').trigger("click");
      await w.get('[data-testid="export-pdf-btn"]').trigger("click");
      await vi.waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
      expect(bothMountedDuringPrint).toBe(true);
      await vi.waitFor(() => expect(w.find('[data-testid="report-body"]').exists()).toBe(false));
      expect(w.find('[data-testid="report-panel-overview"]').exists()).toBe(true);
    } finally {
      printSpy.mockRestore();
      w.unmount();
    }
  });

  it("UT-NEW-06: ConversationTurn distinguishes live completion from history load", async () => {
    const liveTurn = makeTurn({
      id: "turn-live",
      status: "RUNNING",
      report: null,
      completedAt: null,
    });
    const liveWrapper = mount(ConversationTurn, {
      props: { turn: liveTurn, ticker: "AAPL" },
      global: { stubs },
    });
    await liveWrapper.setProps({
      turn: makeTurn({ id: "turn-live", status: "COMPLETED", report: bundle() }),
    });
    expect(liveWrapper.get('[data-testid="report-tab-full"]').attributes("aria-selected")).toBe(
      "true",
    );
    expect(liveWrapper.get('[data-testid="overview-ready-banner"]').isVisible()).toBe(true);
    expect(liveWrapper.emitted("reportTabChange")?.at(-1)).toEqual([
      { turnId: "turn-live", tab: "report" },
    ]);
    liveWrapper.unmount();

    const historyTurn = makeTurn({ id: "turn-history", status: "COMPLETED", report: bundle() });
    const historyWrapper = mount(ConversationTurn, {
      props: { turn: historyTurn, ticker: "AAPL" },
      global: { stubs },
    });
    expect(
      historyWrapper.get('[data-testid="report-tab-overview"]').attributes("aria-selected"),
    ).toBe("true");
    expect(historyWrapper.find('[data-testid="overview-ready-banner"]').exists()).toBe(false);
    expect(historyWrapper.emitted("reportTabChange")?.at(-1)).toEqual([
      { turnId: "turn-history", tab: "overview" },
    ]);
    historyWrapper.unmount();
  });

  it("UT-NEW-07: hides tabs and ready banner for non-structured or plan reports while preserving market header", () => {
    const unstructured = { ...bundle(), researchOverview: undefined };
    const wUnstructured = mount(ReportReader, {
      props: { bundle: unstructured, ticker: "AAPL", justCompletedLive: true },
      global: { stubs },
    });
    expect(wUnstructured.find('[data-testid="report-view-tabs"]').exists()).toBe(false);
    expect(wUnstructured.find('[data-testid="overview-ready-banner"]').exists()).toBe(false);
    expect(wUnstructured.get('[data-testid="report-body"]').isVisible()).toBe(true);
    expect(wUnstructured.find('[data-testid="ticker-header"]').exists()).toBe(true);
    wUnstructured.unmount();

    const wPlan = mount(ReportReader, {
      props: { bundle: bundle(), plan: true, justCompletedLive: true },
      global: { stubs },
    });
    expect(wPlan.find('[data-testid="report-view-tabs"]').exists()).toBe(false);
    expect(wPlan.find('[data-testid="overview-ready-banner"]').exists()).toBe(false);
    expect(wPlan.get('[data-testid="report-body"]').isVisible()).toBe(true);
    expect(wPlan.find('[data-testid="ticker-header"]').exists()).toBe(false);
    wPlan.unmount();
  });
});

describe("overview zero-empty-shell and TOC sync (TC-UI01–TC-UI10)", () => {
  it("TC-UI01: AnalystsOverview with 1 covered dimension and no specialists renders 1-col card, uncovered footnote, no specialist strip, and maps depth_pct", async () => {
    const b = bundle();
    const riskId = "ev_dddd3333";
    addRecord(b, {
      ...evidence(riskId, "compute", "quant:risk"),
      rawPayload: { from: "2026-10-01", to: "2026-12-18", max_drawdown: { depth_pct: -8.92 } },
    });
    b.researchOverview = {
      version: 1,
      analyses: [
        {
          dimension: "fundamentals",
          stance: "neutral",
          summary: "基本面稳健",
          evidenceIds: [qid],
          metrics: [
            { label: "depth_pct", value: -8.92, unit: "%", asOf: date, evidenceId: riskId },
          ],
        },
      ],
    };
    const w = mount(ReportReader, { props: { bundle: b }, global: { stubs } });
    const overview = w.get('[data-testid="analysts-overview"]');
    expect(overview.text()).toContain("1 / 4 维已覆盖");
    expect(overview.findAll("article")).toHaveLength(1);
    expect(overview.find('[data-testid="analysis-fundamentals"]').exists()).toBe(true);
    expect(overview.find('[data-testid="analysis-technical"]').exists()).toBe(false);
    expect(overview.find('[data-testid="analysis-news"]').exists()).toBe(false);
    expect(overview.find('[data-testid="analysis-sentiment"]').exists()).toBe(false);
    const grid = overview.find(".grid");
    expect(grid.classes()).toContain("grid-cols-1");
    expect(overview.get('[data-testid="analysts-uncovered-note"]').text()).toBe(
      "未覆盖维度：技术面、新闻与事件、市场情绪",
    );
    expect(overview.find('[data-testid="analyst-specialist-coverage"]').exists()).toBe(false);
    await overview.get('[data-testid="analysis-fundamentals"] button').trigger("click");
    expect(overview.get('[data-testid="analysis-metric"]').text()).toContain("最大回撤");
    w.unmount();
  });

  it("TC-UI02: AnalystsOverview with 0 covered dimensions and no specialists is not rendered by ReportReader", () => {
    const b = bundle();
    b.researchOverview = {
      version: 1,
      verdict: { summary: "仅结论", evidenceIds: [qid] },
      analyses: [],
    };
    const view = researchReportView(b);
    expect(view.hasAnalysts).toBe(false);
    const w = mount(ReportReader, { props: { bundle: b }, global: { stubs } });
    expect(w.find('[data-testid="analysts-overview"]').exists()).toBe(false);
    w.unmount();
  });

  it("TC-UI03: AnalystsOverview with all 4 dimensions covered and specialists renders 4 cards, no uncovered note, and specialist strip", () => {
    const b = bundle();
    b.researchOverview = {
      version: 1,
      analyses: [
        { dimension: "fundamentals", stance: "bullish", summary: "基本面", evidenceIds: [qid] },
        { dimension: "technical", stance: "neutral", summary: "技术面", evidenceIds: [hid] },
        { dimension: "news", stance: "bullish", summary: "新闻面", evidenceIds: [qid] },
        { dimension: "sentiment", stance: "bearish", summary: "情绪面", evidenceIds: [qid] },
      ],
    };
    const w = mount(ReportReader, {
      props: {
        bundle: b,
        specialists: [
          {
            subRunId: "sub-1",
            agent: "quant",
            label: "Quant",
            brief: "",
            status: "completed",
            seq: 1,
            updatedAt: date,
          },
        ],
      },
      global: { stubs },
    });
    const overview = w.get('[data-testid="analysts-overview"]');
    expect(overview.text()).toContain("4 / 4 维已覆盖");
    expect(overview.findAll("article")).toHaveLength(4);
    expect(overview.find('[data-testid="analysts-uncovered-note"]').exists()).toBe(false);
    expect(overview.get('[data-testid="analyst-specialist-coverage"]').text()).toContain(
      "量化分析 · 已完成",
    );
    w.unmount();
  });

  it("TC-UI04: RiskExecutionPanel with 1 scenario and no risk calculations or rules renders 1-col scenario only", () => {
    const b = bundle();
    b.researchOverview = {
      version: 1,
      riskExecution: {
        scenarios: [{ profile: "balanced", assumptions: "均衡等待", evidenceIds: [qid] }],
      },
    };
    const w = mount(ReportReader, { props: { bundle: b }, global: { stubs } });
    const panel = w.get('[data-testid="risk-execution-panel"]');
    expect(panel.findAll("article")).toHaveLength(1);
    expect(panel.find('[data-testid="risk-balanced"]').exists()).toBe(true);
    expect(panel.find('[data-testid="risk-aggressive"]').exists()).toBe(false);
    expect(panel.find('[data-testid="risk-conservative"]').exists()).toBe(false);
    expect(panel.find(".grid").classes()).toContain("grid-cols-1");
    expect(panel.find('[data-testid="historical-risk"]').exists()).toBe(false);
    expect(panel.find('[data-testid="execution-rules"]').exists()).toBe(false);
    w.unmount();
  });

  it("TC-UI05: RiskExecutionPanel with 0 scenarios but historical risk and rules hides scenario section", () => {
    const b = bundle();
    const rid = "ev_aaaaaaaa";
    addRecord(b, {
      ...evidence(rid, "compute", "quant:risk"),
      rawPayload: { max_drawdown: { depth_pct: -10.5 }, volatility_pct: 18 },
    });
    b.researchOverview = {
      version: 1,
      riskExecution: {
        scenarios: [],
        rules: [{ text: "跌破支撑减仓", evidenceIds: [rid] }],
        riskMetricRefs: [rid],
      },
    };
    const w = mount(ReportReader, { props: { bundle: b }, global: { stubs } });
    const panel = w.get('[data-testid="risk-execution-panel"]');
    expect(panel.findAll("article")).toHaveLength(0);
    expect(panel.text()).not.toContain("以下为研究报告中的情景假设与建议。");
    expect(panel.get('[data-testid="historical-risk"]').text()).toContain("-10.5%");
    expect(panel.get('[data-testid="execution-rules"]').text()).toContain("跌破支撑减仓");
    w.unmount();
  });

  it("TC-UI06: RiskExecutionPanel with no data is not rendered by ReportReader", () => {
    const b = bundle();
    b.researchOverview = {
      version: 1,
      verdict: { summary: "仅结论", evidenceIds: [qid] },
    };
    const view = researchReportView(b);
    expect(view.hasRisk).toBe(false);
    const w = mount(ReportReader, { props: { bundle: b }, global: { stubs } });
    expect(w.find('[data-testid="risk-execution-panel"]').exists()).toBe(false);
    w.unmount();
  });

  it("TC-UI07: ExecutiveVerdictCard with summary-only omits empty placeholders and hides when verdict absent", () => {
    const b = bundle();
    b.researchOverview = {
      version: 1,
      verdict: { summary: "仅有一段核心总结", evidenceIds: [qid] },
    };
    const w = mount(ReportReader, { props: { bundle: b }, global: { stubs } });
    const card = w.get('[data-testid="executive-verdict"]');
    expect(card.get('[data-testid="verdict-summary"]').text()).toContain("仅有一段核心总结");
    expect(card.find('[data-testid="verdict-rating"]').exists()).toBe(false);
    expect(card.find('[data-testid="verdict-position"]').exists()).toBe(false);
    expect(card.find('[data-testid="verdict-confidence"]').exists()).toBe(false);
    expect(card.findAll("section")).toHaveLength(0);
    expect(card.text()).not.toContain("未覆盖");
    w.unmount();

    const noVerdict = bundle();
    noVerdict.researchOverview = {
      version: 1,
      analyses: [{ dimension: "technical", summary: "仅技术面", evidenceIds: [qid] }],
    };
    expect(researchReportView(noVerdict).hasVerdict).toBe(false);
    const w2 = mount(ReportReader, { props: { bundle: noVerdict }, global: { stubs } });
    expect(w2.find('[data-testid="executive-verdict"]').exists()).toBe(false);
    w2.unmount();
  });

  it("TC-UI08: BullBearDebate with bearCase-only renders single-column bear card and hides when debate absent", () => {
    const b = bundle();
    b.researchOverview = {
      version: 1,
      debate: {
        bullCase: [],
        bearCase: [{ text: "估值偏高且增速放缓", evidenceIds: [qid] }],
      },
    };
    const w = mount(ReportReader, { props: { bundle: b }, global: { stubs } });
    const debate = w.get('[data-testid="bull-bear-debate"]');
    expect(debate.find('[data-testid="bear-case"]').exists()).toBe(true);
    expect(debate.find('[data-testid="bull-case"]').exists()).toBe(false);
    expect(debate.find('[data-testid="debate-contention"]').exists()).toBe(false);
    expect(debate.find('[data-testid="debate-synthesis"]').exists()).toBe(false);
    expect(debate.find(".grid").classes()).toContain("grid-cols-1");
    w.unmount();

    const noDebate = bundle();
    noDebate.researchOverview = {
      version: 1,
      verdict: { summary: "无辩论", evidenceIds: [qid] },
    };
    expect(researchReportView(noDebate).hasDebate).toBe(false);
    const w2 = mount(ReportReader, { props: { bundle: noDebate }, global: { stubs } });
    expect(w2.find('[data-testid="bull-bear-debate"]').exists()).toBe(false);
    w2.unmount();
  });

  it("TC-UI09: researchReportView visibility flags align 1:1 with rendered sections and overview TOC", () => {
    const b = bundle();
    const view = researchReportView(b, { ticker: "AAPL" });
    expect(view.structured).toBe(true);
    expect(view.hasVerdict).toBe(true);
    expect(view.markets.length).toBeGreaterThan(0);
    expect(view.hasAnalysts).toBe(true);
    expect(view.hasDebate).toBe(false);
    expect(view.hasRisk).toBe(false);

    const w = mount(ReportReader, { props: { bundle: b, ticker: "AAPL" }, global: { stubs } });
    expect(w.find("#section-verdict").exists()).toBe(true);
    expect(w.find("#section-market").exists()).toBe(true);
    expect(w.find("#section-analysts").exists()).toBe(true);
    expect(w.find("#section-debate").exists()).toBe(false);
    expect(w.find("#section-risk").exists()).toBe(false);
    w.unmount();
  });

  it("TC-UI10: view.structured strictly equals (hasVerdict || hasAnalysts || hasDebate || hasRisk) and guards AR-08", () => {
    // Only specialists non-empty with 0 covered dimensions -> hasAnalysts=false, structured=false
    const onlySpecialists = bundle();
    onlySpecialists.researchOverview = { version: 1, analyses: [] };
    const specialistView = researchReportView(onlySpecialists, {
      specialists: [
        {
          subRunId: "sub-only",
          agent: "equity",
          label: "Equity",
          brief: "",
          status: "completed",
          seq: 1,
          updatedAt: date,
        },
      ],
    });
    expect(specialistView.hasVerdict).toBe(false);
    expect(specialistView.hasAnalysts).toBe(false);
    expect(specialistView.hasDebate).toBe(false);
    expect(specialistView.hasRisk).toBe(false);
    expect(specialistView.structured).toBe(false);

    // Only riskMetricRefs without valid scenarios/rules/riskCalculations -> hasRisk=false, structured=false
    const onlyRiskMetricRefs = bundle();
    onlyRiskMetricRefs.researchOverview = {
      version: 1,
      riskExecution: { scenarios: [], riskMetricRefs: [hid] },
    };
    const riskRefView = researchReportView(onlyRiskMetricRefs);
    expect(riskRefView.hasRisk).toBe(false);
    expect(riskRefView.riskExecution).toBeUndefined();
    expect(riskRefView.structured).toBe(false);

    // Invariant holds across partial combinations
    const cases: ResearchOverview[] = [
      { version: 1 },
      { version: 1, verdict: { summary: "v", evidenceIds: [qid] } },
      { version: 1, analyses: [{ dimension: "news", summary: "a", evidenceIds: [qid] }] },
      {
        version: 1,
        debate: { bullCase: [{ text: "b", evidenceIds: [qid] }], bearCase: [] },
      },
      {
        version: 1,
        riskExecution: { scenarios: [], rules: [{ text: "r", evidenceIds: [qid] }] },
      },
    ];
    for (const overview of cases) {
      const v = researchReportView({ ...bundle(), researchOverview: overview });
      expect(v.structured).toBe(v.hasVerdict || v.hasAnalysts || v.hasDebate || v.hasRisk);
    }
  });
});

describe("PriceChart axis clipping guard", () => {
  it("TC-CHART-01: configures rightPriceScale entireTextOnly, bottom margin >= 0.16, and rail height 164", () => {
    chartMocks.createChart.mockClear();
    chartMocks.applyOptions.mockClear();
    const wrapper = mount(PriceChart, {
      props: {
        points: [
          { date: "2026-12-18", close: 225.1 },
          { date: "2026-12-19", close: 228.5 },
        ],
        asOf: date,
        currency: "USD",
        symbol: "AAPL",
        rail: true,
      },
    });
    try {
      expect(chartMocks.createChart).toHaveBeenCalledTimes(1);
      const createOptions = chartMocks.createChart.mock.calls[0]?.[1] as { height?: number };
      expect(createOptions.height).toBe(164);
      const chartContainer = wrapper.get('[aria-label="历史收盘价走势图"]');
      expect(chartContainer.classes()).toContain("h-[164px]");

      const rightPriceScaleCalls = chartMocks.applyOptions.mock.calls
        .map(
          (call) =>
            call[0] as {
              rightPriceScale?: { entireTextOnly?: boolean; scaleMargins?: { bottom?: number } };
            },
        )
        .filter((opts) => opts.rightPriceScale !== undefined);
      expect(rightPriceScaleCalls.length).toBeGreaterThan(0);
      const latest = rightPriceScaleCalls.at(-1)?.rightPriceScale;
      expect(latest?.entireTextOnly).toBe(true);
      expect(latest?.scaleMargins?.bottom).toBeGreaterThanOrEqual(0.16);
    } finally {
      wrapper.unmount();
    }
  });
});

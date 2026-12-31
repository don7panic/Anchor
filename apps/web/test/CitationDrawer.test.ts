// @vitest-environment happy-dom
import type { EvidenceRecord, ResearchSession } from "@anchor/shared";
import { type VueWrapper, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import CitationDrawer from "../src/components/CitationDrawer.vue";
import SidebarNav from "../src/components/SidebarNav.vue";

const mountedWrappers: VueWrapper[] = [];

afterEach(() => {
  while (mountedWrappers.length > 0) {
    mountedWrappers.pop()?.unmount();
  }
  document.body.innerHTML = "";
});

function mountDrawer(evidence: EvidenceRecord) {
  const wrapper = mount(CitationDrawer, {
    props: {
      open: true,
      citation: evidence,
      evidence: [evidence],
    },
    global: {
      stubs: {
        Sheet: {
          template: '<div data-testid="sheet-stub"><slot /></div>',
        },
      },
    },
  });
  mountedWrappers.push(wrapper);
  return wrapper;
}

describe("CitationDrawer Chinese field mapping & macro periods (TC-A5)", () => {
  it("renders Longbridge financial indicators with real Chinese names instead of 财务指标 1", () => {
    const ev: EvidenceRecord = {
      evidenceId: "ev_11223344",
      sessionId: "sess_1",
      kind: "data",
      source: "longport:financial_report_latest",
      title: "NVDA 最新财报",
      summary: "Longbridge 财报数据",
      asOf: "2026-12-26T00:00:00Z",
      rawPayload: {
        currency: "USD",
        report_date: "2026-10-31",
        indicators: [
          { indicator_name: "营业收入", indicator_value: 35082000000, yoy: 0.936, unit: "USD" },
          { indicator_name: "净利润", indicator_value: 19309000000, yoy: 1.089 },
        ],
      },
    };

    const wrapper = mountDrawer(ev);
    const valuesText = wrapper.find('[data-testid="citation-values"]').text();
    expect(valuesText).toContain("营业收入");
    expect(valuesText).toContain("净利润");
    expect(valuesText).toContain("报告期");
    expect(valuesText).not.toContain("财务指标 1");
    expect(valuesText).not.toContain("财务指标 2");
  });

  it("strips modules.<module>. prefix for Yahoo fields and maps to Chinese labels", () => {
    const ev: EvidenceRecord = {
      evidenceId: "ev_22334455",
      sessionId: "sess_1",
      kind: "data",
      source: "yahoo:profile",
      title: "AAPL 公司画像",
      summary: "Yahoo Profile",
      asOf: "2026-12-26T00:00:00Z",
      rawPayload: {
        currency: "USD",
        modules: {
          defaultKeyStatistics: {
            enterpriseValue: 3500000000000,
            priceToBook: 48.2,
            beta: 1.24,
          },
          financialData: {
            profitMargins: 0.264,
            returnOnEquity: 1.47,
            targetMeanPrice: 245.5,
          },
        },
      },
    };

    const wrapper = mountDrawer(ev);
    const valuesText = wrapper.find('[data-testid="citation-values"]').text();
    expect(valuesText).toContain("企业价值");
    expect(valuesText).toContain("市净率");
    expect(valuesText).toContain("贝塔系数");
    expect(valuesText).toContain("净利率");
    expect(valuesText).toContain("净资产收益率 (ROE)");
    expect(valuesText).toContain("分析师目标均价");
    expect(valuesText).not.toContain("modules.defaultKeyStatistics");
    expect(valuesText).not.toContain("enterpriseValue");
  });

  it("summarizes FRED macro:series periods[] and hides raw periods[0].observationAt keys", () => {
    const ev: EvidenceRecord = {
      evidenceId: "ev_33445566",
      sessionId: "sess_1",
      kind: "data",
      source: "macro:series",
      title: "T10Y2Y 利差",
      summary: "FRED 10Y-2Y Treasury Spread",
      asOf: "2026-12-26T00:00:00Z",
      rawPayload: {
        seriesId: "T10Y2Y",
        frequency: "daily",
        unit: "%",
        periods: [
          {
            period: "2026-12-22",
            date: "2026-12-22",
            value: 0.21,
            observationAt: "2026-12-22T00:00:00.000Z",
            releaseAt: null,
          },
          {
            period: "2026-12-23",
            date: "2026-12-23",
            value: 0.24,
            observationAt: "2026-12-23T00:00:00.000Z",
            releaseAt: null,
          },
          {
            period: "2026-12-24",
            date: "2026-12-24",
            value: 0.28,
            observationAt: "2026-12-24T00:00:00.000Z",
            releaseAt: null,
          },
        ],
        coverage: {
          requested: 3,
          returned: 3,
          missingPeriods: [],
          releaseTimeKnown: false,
        },
      },
    };

    const wrapper = mountDrawer(ev);
    const valuesText = wrapper.find('[data-testid="citation-values"]').text();
    expect(valuesText).toContain("序列代码");
    expect(valuesText).toContain("最新观测值");
    expect(valuesText).toContain("0.28%");
    expect(valuesText).toContain("最新观测日期");
    expect(valuesText).toContain("2026-12-24");
    expect(valuesText).toContain("样本区间");
    expect(valuesText).toContain("共 3 期，2026-12-22 ~ 2026-12-24");
    expect(valuesText).not.toContain("periods[0]");
    expect(valuesText).not.toContain("observationAt");
    expect(valuesText).not.toContain("releaseTimeKnown");

    const detailsEl = wrapper.find('[data-testid="citation-macro-periods"]');
    expect(detailsEl.exists()).toBe(true);
    expect(detailsEl.text()).toContain("查看全部 3 期观测明细");
  });

  it("maps nested Yahoo/price-history fields to Chinese, hides internal IDs, collapses date arrays, and deduplicates rows", () => {
    const ev: EvidenceRecord = {
      evidenceId: "ev_44556677",
      sessionId: "sess_1",
      kind: "data",
      source: "yahoo:price_history",
      title: "AAPL 历史行情与画像",
      summary: "Yahoo Data",
      asOf: "2026-12-26T00:00:00Z",
      rawPayload: {
        currency: "USD",
        quoteCurrency: "USD",
        priceBasis: "split_dividend_adjusted",
        regularMarketTime: "2026-12-25T21:00:00Z",
        fullTimeEmployees: 164000,
        priceToSalesTrailing12Months: 8.75,
        grossProfits: 180000000000,
        units: { currency: "USD" },
        dates: ["2026-01-02", "2026-06-15", "2026-12-24"],
        adjusted: {
          dates: ["2026-01-02", "2026-06-15", "2026-12-24"],
        },
        possibleGapDates: ["2026-07-03"],
        inputEvidenceIds: ["ev_aaaa1111", "ev_bbbb2222"],
        priceInputs: [{ evidenceId: "ev_aaaa1111", priceBasis: "provider_close" }],
        modules: {
          price: { regularMarketPrice: 230.5, currency: "USD" },
          financialData: {
            currentPrice: 230.5,
            financialCurrency: "USD",
            totalRevenue: 391000000000,
          },
          summaryDetail: { totalRevenue: 391000000000 },
        },
      },
    };

    const wrapper = mountDrawer(ev);
    const dts = wrapper.findAll('[data-testid="citation-values"] dt').map((n) => n.text());
    const valuesText = wrapper.find('[data-testid="citation-values"]').text();

    expect(valuesText).toContain("全职员工数");
    expect(valuesText).toContain("价格口径");
    expect(valuesText).toContain("复权收盘价");
    expect(valuesText).toContain("报价币种");
    expect(valuesText).toContain("最新行情时间");
    expect(valuesText).toContain("市销率 (TTM)");
    expect(valuesText).toContain("毛利润");
    expect(valuesText).toContain("观测区间日期");
    expect(valuesText).toContain("共 3 个交易日（2026-01-02 ~ 2026-12-24）");
    expect(valuesText).toContain("可能缺失交易日");

    // Internal tracking fields and flattened date indices must be hidden/collapsed
    expect(valuesText).not.toContain("inputEvidenceIds");
    expect(valuesText).not.toContain("priceInputs");
    expect(valuesText).not.toContain("dates[0]");
    expect(valuesText).not.toContain("possibleGapDates[0]");

    // Deduplicated (label, value) pairs across Yahoo submodules
    expect(dts.filter((l) => l === "计价币种")).toHaveLength(1);
    expect(dts.filter((l) => l === "最新价")).toHaveLength(1);
    expect(dts.filter((l) => l === "营业收入")).toHaveLength(1);
    expect(dts.filter((l) => l === "观测区间日期")).toHaveLength(1);
  });
});

describe("CitationDrawer humanization & technical details (TC-CD01–TC-CD07)", () => {
  it("TC-CD01: maps quant:risk engineering keys to Chinese labels without leaking raw field names", () => {
    const ev: EvidenceRecord = {
      evidenceId: "ev_55667788",
      sessionId: "sess_1",
      kind: "compute",
      source: "quant:risk",
      title: "Risk Metrics (600519.SS)",
      summary: "风险指标计算结果",
      asOf: "2026-12-26T00:00:00Z",
      rawPayload: {
        returns: 251,
        sortino: 1.42,
        calmar: 0.85,
        max_drawdown: {
          depth_pct: -18.5,
          peak: "2026-03-01",
          trough: "2026-06-15",
          recovered: "2026-10-20",
        },
        best_day: { date: "2026-04-02", return_pct: 6.1 },
        worst_day: { date: "2026-05-11", return_pct: -5.4 },
      },
    };

    const wrapper = mountDrawer(ev);
    const valuesText = wrapper.find('[data-testid="citation-values"]').text();
    expect(valuesText).toContain("回撤高点日期");
    expect(valuesText).toContain("回撤低点日期");
    expect(valuesText).toContain("回撤修复日期");
    expect(valuesText).toContain("收益率样本数");
    expect(valuesText).toContain("索提诺比率");
    expect(valuesText).toContain("卡玛比率");
    expect(valuesText).toContain("最大单日涨幅日期");
    expect(valuesText).toContain("最大单日涨幅");
    expect(valuesText).toContain("最大单日跌幅日期");
    expect(valuesText).toContain("最大单日跌幅");

    expect(valuesText).not.toContain("max_drawdown.peak");
    expect(valuesText).not.toContain("max_drawdown.trough");
    expect(valuesText).not.toContain("max_drawdown.recovered");
    expect(valuesText).not.toContain("returns");
    expect(valuesText).not.toContain("sortino");
    expect(valuesText).not.toContain("calmar");
    expect(valuesText).not.toContain("best_day");
    expect(valuesText).not.toContain("worst_day");
  });

  it("TC-CD02: filters out machine-generated 'Computed ... from ev_xxxx' summaries", () => {
    const ev: EvidenceRecord = {
      evidenceId: "ev_66778899",
      sessionId: "sess_1",
      kind: "compute",
      source: "quant:risk",
      title: "Risk Metrics (AAPL)",
      summary: "Computed Risk Metrics (AAPL) from ev_aaaa1111, ev_bbbb2222",
      asOf: "2026-12-26T00:00:00Z",
      rawPayload: { sharpe: 1.2 },
    };

    const wrapper = mountDrawer(ev);
    expect(wrapper.find('[data-testid="citation-summary"]').exists()).toBe(false);
    const mainText = wrapper.find('[data-testid="citation-values"]').text();
    expect(mainText).not.toContain("Computed Risk Metrics");
    expect(mainText).not.toContain("ev_aaaa1111");
  });

  it("TC-CD03: deduplicates asOf/sourceUrl/evidenceId in citation-values while preserving sr-only ISO asOf", () => {
    const ev: EvidenceRecord = {
      evidenceId: "ev_77889900",
      sessionId: "sess_1",
      kind: "data",
      source: "yahoo:quote",
      title: "AAPL Quote",
      summary: "实时报价",
      url: "https://finance.yahoo.com/quote/AAPL",
      asOf: "2026-12-26T12:34:56.000Z",
      rawPayload: {
        asOf: "2026-12-26T12:34:56.000Z",
        sourceUrl: "https://finance.yahoo.com/quote/AAPL",
        source: "yahoo:quote",
        evidenceId: "ev_77889900",
        price: 230.5,
      },
    };

    const wrapper = mountDrawer(ev);
    const asOfEl = wrapper.find('[data-testid="citation-as-of"]');
    expect(asOfEl.text()).toContain("2026-12-26T12:34:56.000Z");
    expect(asOfEl.find(".sr-only").text()).toContain("2026-12-26T12:34:56.000Z");

    const valuesText = wrapper.find('[data-testid="citation-values"]').text();
    expect(valuesText).not.toContain("数据截止时间");
    expect(valuesText).not.toContain("来源地址");
    expect(valuesText).not.toContain("数据源");
    expect(valuesText).not.toContain("evidenceId");
    expect(valuesText).not.toContain("ev_77889900");
  });

  it("TC-CD04: isolates split_dividend_adjusted last_close into technical details with explicit label", () => {
    const ev: EvidenceRecord = {
      evidenceId: "ev_88990011",
      sessionId: "sess_1",
      kind: "compute",
      source: "quant:risk",
      title: "Risk Metrics (600519.SS)",
      summary: "贵州茅台风险测算",
      asOf: "2026-12-26T00:00:00Z",
      rawPayload: {
        last_close: 10771.73,
        volatility_pct: 22.5,
        priceInputs: [
          {
            evidenceId: "ev_12345678",
            priceBasis: "split_dividend_adjusted",
          },
        ],
      },
    };

    const wrapper = mountDrawer(ev);
    const valuesText = wrapper.find('[data-testid="citation-values"]').text();
    expect(valuesText).not.toContain("last_close");
    expect(valuesText).not.toContain("10,771.73");
    expect(valuesText).toContain("年化波动率");

    const techDetails = wrapper.find('[data-testid="citation-technical-details"]');
    expect(techDetails.exists()).toBe(true);
    expect(techDetails.text()).toContain("后复权计算基准价（非当前市价）");
    expect(techDetails.text()).toContain("10,771.73");
  });

  it("TC-CD05: folds evidenceId, inputEvidenceIds, and bounded raw JSON into default-collapsed technical details", () => {
    const ev: EvidenceRecord = {
      evidenceId: "ev_99001122",
      sessionId: "sess_1",
      kind: "compute",
      source: "quant:risk",
      title: "Risk Metrics (AAPL)",
      summary: "风险计算",
      asOf: "2026-12-26T00:00:00Z",
      rawPayload: {
        sharpe: 1.5,
        inputEvidenceIds: ["ev_aaaa1111", "ev_bbbb2222"],
      },
    };

    const wrapper = mountDrawer(ev);
    // Evidence ID is not shown in the top badge row
    const badgeRow = wrapper.find('[data-testid="citation-kind-badge"]').element.parentElement;
    expect(badgeRow?.textContent).not.toContain("ev_99001122");

    const techDetails = wrapper.find('[data-testid="citation-technical-details"]');
    expect(techDetails.exists()).toBe(true);
    expect(techDetails.attributes("open")).toBeUndefined();

    // evidenceId remains mounted in DOM even when <details> is collapsed
    const evIdEl = techDetails.find('[data-testid="citation-evidence-id"]');
    expect(evIdEl.exists()).toBe(true);
    expect(evIdEl.text()).toBe("ev_99001122");

    expect(techDetails.text()).toContain("ev_aaaa1111, ev_bbbb2222");
    const pre = techDetails.find('[data-testid="citation-raw-payload"]');
    expect(pre.exists()).toBe(true);
    expect(pre.text()).toContain('"sharpe": 1.5');
    expect(pre.text()).toContain('"inputEvidenceIds"');
  });

  it("TC-CD06: humanizes quant:risk windows[] return items without leaking raw array keys", () => {
    const ev: EvidenceRecord = {
      evidenceId: "ev_aabbccdd",
      sessionId: "sess_1",
      kind: "compute",
      source: "quant:risk",
      title: "Risk Metrics (AAPL)",
      summary: "区间收益测算",
      asOf: "2026-12-26T00:00:00Z",
      rawPayload: {
        windows: [
          { window: "1 week", from: "2026-12-19", return_pct: 1.2 },
          { window: "1 month", from: "2026-11-19", return_pct: 4.5 },
          { window: "3 months", from: "2026-09-19", return_pct: -2.3 },
          { window: "6 months", from: "2026-06-19", return_pct: 8.1 },
          { window: "year to date", from: "2025-12-31", return_pct: 15.4 },
          { window: "1 year", from: "2025-12-19", return_pct: 18.2 },
        ],
      },
    };

    const wrapper = mountDrawer(ev);
    const valuesEl = wrapper.find('[data-testid="citation-values"]');
    const valuesText = valuesEl.text();
    expect(valuesText).toContain("近1周收益率");
    expect(valuesText).toContain("1.2%");
    expect(valuesText).toContain("近1月收益率");
    expect(valuesText).toContain("4.5%");
    expect(valuesText).toContain("近3月收益率");
    expect(valuesText).toContain("-2.3%");
    expect(valuesText).toContain("近6月收益率");
    expect(valuesText).toContain("年初至今收益率");
    expect(valuesText).toContain("近1年收益率");
    expect(valuesText).not.toContain("windows[0].window");
    expect(valuesText).not.toContain("windows[0].return_pct");
  });

  it("TC-CD07: renders collapsed technical details with evidenceId (no raw JSON pre) for agent_report, and keeps FRED source in macro:series", () => {
    const agentEv: EvidenceRecord = {
      evidenceId: "ev_ccddeeff",
      sessionId: "sess_1",
      kind: "agent_report",
      source: "specialist:risk",
      title: "风险评估专家报告",
      summary: "专项风险分析结论",
      asOf: "2026-12-26T00:00:00Z",
      rawPayload: {
        report: "风险可控，注意估值回撤风险。",
      },
    };

    const agentWrapper = mountDrawer(agentEv);
    const techDetails = agentWrapper.find('[data-testid="citation-technical-details"]');
    expect(techDetails.exists()).toBe(true);
    expect(techDetails.attributes("open")).toBeUndefined();
    const evIdEl = techDetails.find('[data-testid="citation-evidence-id"]');
    expect(evIdEl.exists()).toBe(true);
    expect(evIdEl.text()).toBe("ev_ccddeeff");
    expect(techDetails.find('[data-testid="citation-raw-payload"]').exists()).toBe(false);

    const macroEv: EvidenceRecord = {
      evidenceId: "ev_ddeeff00",
      sessionId: "sess_1",
      kind: "data",
      source: "macro:series",
      title: "10Y-2Y Treasury Spread",
      summary: "美债利差数据",
      asOf: "2026-12-26T00:00:00Z",
      rawPayload: {
        source: "FRED",
        seriesId: "T10Y2Y",
        unit: "%",
      },
    };

    const macroWrapper = mountDrawer(macroEv);
    const macroValuesText = macroWrapper.find('[data-testid="citation-values"]').text();
    expect(macroValuesText).toContain("数据源");
    expect(macroValuesText).toContain("FRED");
  });
});

describe("SidebarNav semantic decoupling (TC-A6)", () => {
  it("does not use emerald/green for COMPLETED or red/destructive for FAILED status dots", () => {
    const sessions: ResearchSession[] = [
      {
        id: "sess_done",
        title: "NVDA 深度分析",
        ticker: "NVDA",
        status: "COMPLETED",
        preferredAgent: "codex",
        createdAt: "2026-12-26T01:00:00Z",
        updatedAt: "2026-12-26T02:00:00Z",
      },
      {
        id: "sess_fail",
        title: "AAPL 估值失败",
        ticker: "AAPL",
        status: "FAILED",
        preferredAgent: "codex",
        createdAt: "2026-12-26T01:00:00Z",
        updatedAt: "2026-12-26T01:30:00Z",
      },
    ];

    const wrapper = mount(SidebarNav, {
      props: {
        sessions,
        activeSessionId: null,
        envStatus: { tone: "error", label: "引擎异常" },
      },
    });
    mountedWrappers.push(wrapper);

    const doneDot = wrapper
      .find('[data-testid="session-item-sess_done"] span.rounded-full')
      .classes()
      .join(" ");
    expect(doneDot).not.toMatch(/emerald|green/);

    const failDot = wrapper
      .find('[data-testid="session-item-sess_fail"] span.rounded-full')
      .classes()
      .join(" ");
    expect(failDot).not.toMatch(/red|destructive/);
    expect(failDot).toContain("amber");

    const envDot = wrapper
      .find('[data-testid="env-status-pill"] span.rounded-full')
      .classes()
      .join(" ");
    expect(envDot).not.toMatch(/red|destructive/);
    expect(envDot).toContain("amber");
  });
});

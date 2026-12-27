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

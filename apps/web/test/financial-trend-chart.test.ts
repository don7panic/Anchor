// @vitest-environment happy-dom
import type { CitationSource, EvidenceRecord, ReportBundle } from "@anchor/shared";
import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { nextTick } from "vue";
import FinancialTrendChart from "../src/components/FinancialTrendChart.vue";
import {
  type FinancialTrendSeries,
  extractFinancialSeries,
} from "../src/utils/adapters/financial-series";

const SESSION_ID = "sess_fin_1";

function makeEvidence(overrides: Partial<EvidenceRecord>): EvidenceRecord {
  return {
    evidenceId: "ev_fin00001",
    sessionId: SESSION_ID,
    kind: "data",
    source: "eastmoney:fundamentals",
    title: "Financial Fundamentals",
    url: "https://data.eastmoney.com/bbsj/600519.html",
    asOf: "2026-12-20T09:00:00Z",
    summary: "Fundamentals snapshot",
    rawPayload: {},
    contentHash: "hash_fin_1",
    createdAt: "2026-12-20T09:00:00Z",
    ...overrides,
  };
}

function makeBundle(
  frozenEvidence: EvidenceRecord[],
  sessionId = SESSION_ID,
): Pick<ReportBundle, "sessionId" | "frozenEvidence"> {
  return { sessionId, frozenEvidence };
}

function makeSource(
  evidenceId: string,
  n: number,
  source = "eastmoney:fundamentals",
): CitationSource {
  return {
    n,
    evidenceId,
    source,
    title: "财报数据",
    asOf: "2026-12-20T09:00:00Z",
    kind: "data",
  };
}

function assertAllSvgNumbersFinite(wrapper: ReturnType<typeof mount>): void {
  const numericAttrs = ["x", "y", "width", "height", "x1", "y1", "x2", "y2", "cx", "cy", "r"];
  const elements = wrapper.findAll('svg[role="img"] *');
  for (const el of elements) {
    for (const attr of numericAttrs) {
      const raw = el.attributes(attr);
      if (raw !== undefined) {
        expect(raw, `attr ${attr} on <${el.element.tagName}>`).not.toContain("NaN");
        expect(raw, `attr ${attr} on <${el.element.tagName}>`).not.toContain("Infinity");
        const parsed = Number(raw);
        expect(Number.isFinite(parsed), `${attr}=${raw} should be finite`).toBe(true);
      }
    }
    const d = el.attributes("d");
    if (d !== undefined) {
      expect(d).not.toContain("NaN");
      expect(d).not.toContain("Infinity");
    }
  }
}

describe("financial-series adapter & FinancialTrendChart", () => {
  const mountedWrappers: Array<{ unmount: () => void }> = [];

  afterEach(() => {
    while (mountedWrappers.length > 0) {
      mountedWrappers.pop()?.unmount();
    }
    document.body.innerHTML = "";
  });

  it("FIN-01: extracts A-share eastmoney mixed periods sorted ascending and defaults to annual mode", () => {
    const ev = makeEvidence({
      evidenceId: "ev_em000001",
      rawPayload: {
        provider: "eastmoney",
        market: "a_share",
        ticker: "600519.SH",
        name: "贵州茅台",
        reportingCurrency: "CNY",
        valuationCurrency: "CNY",
        periods: [
          {
            reportDate: "2025-09-30",
            reportType: "2025三季报",
            revenue: 1280e8,
            revenueYoY: 8.5,
            netProfit: 640e8,
            netProfitYoY: 7.2,
          },
          {
            reportDate: "2023-12-31",
            reportType: "2023年报",
            revenue: 1505e8,
            revenueYoY: 18.0,
            netProfit: 747e8,
            netProfitYoY: 19.2,
          },
          {
            reportDate: "2025-03-31",
            reportType: "2025一季报",
            revenue: 510e8,
            revenueYoY: 10.1,
            netProfit: 265e8,
            netProfitYoY: 9.8,
          },
          {
            reportDate: "2024-12-31",
            reportType: "2024年报",
            revenue: 1741e8,
            revenueYoY: 15.7,
            netProfit: 862e8,
            netProfitYoY: 15.4,
          },
          {
            reportDate: "2022-12-31",
            reportType: "2022年报",
            revenue: 1275e8,
            revenueYoY: 16.5,
            netProfit: 627e8,
            netProfitYoY: 19.6,
          },
        ],
      },
    });

    const result = extractFinancialSeries(makeBundle([ev]));
    expect(result).toHaveLength(1);
    const series = result[0];
    if (!series) throw new Error("Expected series");
    expect(series.source).toBe("eastmoney:fundamentals");
    expect(series.ticker).toBe("600519.SH");
    expect(series.name).toBe("贵州茅台");
    expect(series.currency).toBe("CNY");
    expect(series.currencyUnverified).toBe(false);
    expect(series.defaultMode).toBe("annual");
    expect(series.availableModes).toEqual([
      { id: "annual", label: "年度" },
      { id: "all", label: "全部报告期" },
    ]);
    expect(series.annualPoints.map((p) => p.label)).toEqual(["22FY", "23FY", "24FY"]);
    expect(series.allPoints.map((p) => p.reportDate)).toEqual([
      "2022-12-31",
      "2023-12-31",
      "2024-12-31",
      "2025-03-31",
      "2025-09-30",
    ]);
    expect(series.allPoints[3]?.cumulative).toBe(true);
    expect(series.allPoints[4]?.cumulative).toBe(true);
  });

  it("FIN-02: marks HK eastmoney reporting currency as unverified and never displays HKD", () => {
    const ev = makeEvidence({
      evidenceId: "ev_hk000001",
      rawPayload: {
        provider: "eastmoney",
        market: "hk_equity",
        ticker: "00700.HK",
        name: "腾讯控股",
        reportingCurrency: null,
        valuationCurrency: "HKD",
        periods: [
          {
            reportDate: "2023-12-31",
            reportType: "2023年报",
            revenue: 6090e8,
            revenueYoY: 9.8,
            netProfit: 1152e8,
            netProfitYoY: -38.8,
          },
          {
            reportDate: "2024-12-31",
            reportType: "2024年报",
            revenue: 6603e8,
            revenueYoY: 8.4,
            netProfit: 1941e8,
            netProfitYoY: 68.5,
          },
        ],
      },
    });

    const result = extractFinancialSeries(makeBundle([ev]));
    expect(result).toHaveLength(1);
    const series = result[0];
    if (!series) throw new Error("Expected series");
    expect(series.currency).toBeNull();
    expect(series.currencyUnverified).toBe(true);

    const wrapper = mount(FinancialTrendChart, {
      props: {
        seriesList: result,
        sources: [makeSource("ev_hk000001", 1)],
        evidence: [ev],
      },
    });
    mountedWrappers.push(wrapper);

    expect(wrapper.find('[data-testid="financial-currency-unverified"]').text()).toContain(
      "财报原币种未核验",
    );
    expect(wrapper.text()).not.toContain("HKD");
  });

  it("FIN-03: falls back to all mode with mixed-period notice when fewer than 2 annual periods exist", () => {
    const ev = makeEvidence({
      evidenceId: "ev_mix00001",
      rawPayload: {
        provider: "eastmoney",
        market: "a_share",
        ticker: "300750.SZ",
        name: "宁德时代",
        reportingCurrency: "CNY",
        periods: [
          {
            reportDate: "2024-12-31",
            reportType: "2024年报",
            revenue: 3620e8,
            revenueYoY: -9.7,
            netProfit: 507e8,
            netProfitYoY: 15.0,
          },
          {
            reportDate: "2025-03-31",
            reportType: "2025一季报",
            revenue: 847e8,
            revenueYoY: 6.2,
            netProfit: 139e8,
            netProfitYoY: 32.8,
          },
          {
            reportDate: "2025-09-30",
            reportType: "2025三季报",
            revenue: 2831e8,
            revenueYoY: 9.3,
            netProfit: 490e8,
            netProfitYoY: 36.2,
          },
        ],
      },
    });

    const result = extractFinancialSeries(makeBundle([ev]));
    expect(result).toHaveLength(1);
    const series = result[0];
    if (!series) throw new Error("Expected series");
    expect(series.defaultMode).toBe("all");
    expect(series.availableModes).toEqual([{ id: "all", label: "全部报告期" }]);
    expect(series.allPoints.map((p) => p.label)).toEqual(["24FY", "25Q1", "25Q3"]);

    const wrapper = mount(FinancialTrendChart, {
      props: {
        seriesList: result,
        sources: [makeSource("ev_mix00001", 1)],
        evidence: [ev],
      },
    });
    mountedWrappers.push(wrapper);

    expect(wrapper.find('[data-testid="financial-mixed-period-notice"]').text()).toContain(
      "含累计/跨期报告，柱高请结合期别阅读",
    );
    expect(wrapper.text()).toContain("24FY");
    expect(wrapper.text()).toContain("25Q1");
    expect(wrapper.text()).toContain("25Q3");
  });

  it("FIN-04: merges paginated SEC income statements and computes deterministic YoY (null when prev <= 0)", () => {
    const page1 = makeEvidence({
      evidenceId: "ev_sec00001",
      source: "sec:statements",
      url: "https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json",
      rawPayload: {
        ticker: "AAPL",
        entityName: "Apple Inc.",
        statement: "income_statement",
        period: "annual",
        periods: [
          {
            periodEnd: "2024-09-28",
            fiscalYear: 2024,
            fiscalPeriod: "FY",
            form: "10-K",
            filed: "2024-11-01",
            currency: "USD",
            metrics: { revenue: 165, netIncome: 25 },
          },
          {
            periodEnd: "2023-09-30",
            fiscalYear: 2023,
            fiscalPeriod: "FY",
            form: "10-K",
            filed: "2023-11-03",
            currency: "USD",
            metrics: { revenue: 150, netIncome: -10 },
          },
        ],
      },
    });
    const page2 = makeEvidence({
      evidenceId: "ev_sec00002",
      source: "sec:statements",
      url: "https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json",
      rawPayload: {
        ticker: "AAPL",
        entityName: "Apple Inc.",
        statement: "income_statement",
        period: "annual",
        periods: [
          {
            periodEnd: "2022-09-24",
            fiscalYear: 2022,
            fiscalPeriod: "FY",
            form: "10-K",
            filed: "2022-10-28",
            currency: "USD",
            metrics: { revenue: 120, netIncome: 20 },
          },
          {
            periodEnd: "2021-09-25",
            fiscalYear: 2021,
            fiscalPeriod: "FY",
            form: "10-K",
            filed: "2021-10-29",
            currency: "USD",
            metrics: { revenue: 100, netIncome: 0 },
          },
          // Duplicate older filing for 2023 should be ignored in favor of page1
          {
            periodEnd: "2023-09-30",
            fiscalYear: 2023,
            fiscalPeriod: "FY",
            form: "10-K",
            filed: "2023-11-01",
            currency: "USD",
            metrics: { revenue: 999, netIncome: 999 },
          },
        ],
      },
    });

    const result = extractFinancialSeries(makeBundle([page1, page2]));
    expect(result).toHaveLength(1);
    const series = result[0];
    if (!series) throw new Error("Expected series");
    expect(series.source).toBe("sec:statements");
    expect(series.currency).toBe("USD");
    expect(series.currencyUnverified).toBe(false);
    expect(series.evidenceIds).toEqual(["ev_sec00001", "ev_sec00002"]);
    expect(series.annualPoints.map((p) => p.label)).toEqual(["21FY", "22FY", "23FY", "24FY"]);

    expect(series.annualPoints[0]?.revenueYoY).toBeNull();
    expect(series.annualPoints[0]?.netProfitYoY).toBeNull();
    expect(series.annualPoints[1]?.revenueYoY).toBe(20);
    // prev netIncome was 0 -> YoY must be null
    expect(series.annualPoints[1]?.netProfitYoY).toBeNull();
    // 2023 revenue came from newer filing (150, not 999)
    expect(series.annualPoints[2]?.revenue).toBe(150);
    expect(series.annualPoints[2]?.revenueYoY).toBe(25);
    expect(series.annualPoints[2]?.netProfitYoY).toBe(-150);
    // prev netIncome in 2023 was -10 -> YoY must be null
    expect(series.annualPoints[3]?.revenueYoY).toBe(10);
    expect(series.annualPoints[3]?.netProfitYoY).toBeNull();
  });

  it("FIN-05: strictly isolates SEC statements with different currencies (USD vs EUR)", () => {
    const usd = makeEvidence({
      evidenceId: "ev_usd00001",
      source: "sec:statements",
      rawPayload: {
        ticker: "ASML",
        entityName: "ASML Holding",
        statement: "income_statement",
        period: "annual",
        periods: [
          {
            periodEnd: "2023-12-31",
            fiscalYear: 2023,
            fiscalPeriod: "FY",
            form: "10-K",
            filed: "2024-02-01",
            currency: "USD",
            metrics: { revenue: 30, netIncome: 8 },
          },
          {
            periodEnd: "2024-12-31",
            fiscalYear: 2024,
            fiscalPeriod: "FY",
            form: "10-K",
            filed: "2025-02-01",
            currency: "USD",
            metrics: { revenue: 33, netIncome: 9 },
          },
        ],
      },
    });
    const eur = makeEvidence({
      evidenceId: "ev_eur00001",
      source: "sec:statements",
      rawPayload: {
        ticker: "ASML",
        entityName: "ASML Holding",
        statement: "income_statement",
        period: "annual",
        periods: [
          {
            periodEnd: "2023-12-31",
            fiscalYear: 2023,
            fiscalPeriod: "FY",
            form: "10-K",
            filed: "2024-02-01",
            currency: "EUR",
            metrics: { revenue: 27, netIncome: 7 },
          },
          {
            periodEnd: "2024-12-31",
            fiscalYear: 2024,
            fiscalPeriod: "FY",
            form: "10-K",
            filed: "2025-02-01",
            currency: "EUR",
            metrics: { revenue: 29, netIncome: 8 },
          },
        ],
      },
    });

    const result = extractFinancialSeries(makeBundle([usd, eur]));
    expect(result).toHaveLength(2);
    expect(result.map((s) => s.currency).sort()).toEqual(["EUR", "USD"]);
    for (const s of result) {
      expect(s.annualPoints).toHaveLength(2);
      expect(s.evidenceIds).toHaveLength(1);
    }
  });

  it("FIN-06: returns empty array and renders nothing for <2 periods, missing data, or cross-session evidence", () => {
    const onePeriod = makeEvidence({
      evidenceId: "ev_one00001",
      rawPayload: {
        provider: "eastmoney",
        market: "a_share",
        ticker: "000001.SZ",
        reportingCurrency: "CNY",
        periods: [
          { reportDate: "2024-12-31", reportType: "2024年报", revenue: 100, netProfit: 20 },
        ],
      },
    });
    const crossSession = makeEvidence({
      evidenceId: "ev_crs00001",
      sessionId: "other_session",
      rawPayload: {
        provider: "eastmoney",
        market: "a_share",
        ticker: "000001.SZ",
        reportingCurrency: "CNY",
        periods: [
          { reportDate: "2023-12-31", reportType: "2023年报", revenue: 100, netProfit: 20 },
          { reportDate: "2024-12-31", reportType: "2024年报", revenue: 120, netProfit: 25 },
        ],
      },
    });

    expect(extractFinancialSeries(makeBundle([onePeriod]))).toEqual([]);
    expect(extractFinancialSeries(makeBundle([]))).toEqual([]);
    expect(extractFinancialSeries(makeBundle([crossSession]))).toEqual([]);

    const wrapper = mount(FinancialTrendChart, {
      props: { seriesList: [], sources: [], evidence: [] },
    });
    mountedWrappers.push(wrapper);
    expect(wrapper.find('[data-testid="financial-trend-chart"]').exists()).toBe(false);
  });

  it("FIN-07: renders negative net profit bars downward below zero baseline with positive height", () => {
    const ev = makeEvidence({
      evidenceId: "ev_neg00001",
      rawPayload: {
        provider: "eastmoney",
        market: "a_share",
        ticker: "002594.SZ",
        reportingCurrency: "CNY",
        periods: [
          {
            reportDate: "2023-12-31",
            reportType: "2023年报",
            revenue: 80e8,
            revenueYoY: 12,
            netProfit: -12.5e8,
            netProfitYoY: null,
          },
          {
            reportDate: "2024-12-31",
            reportType: "2024年报",
            revenue: 95e8,
            revenueYoY: 18.75,
            netProfit: 10e8,
            netProfitYoY: null,
          },
        ],
      },
    });

    const result = extractFinancialSeries(makeBundle([ev]));
    const wrapper = mount(FinancialTrendChart, {
      props: {
        seriesList: result,
        sources: [makeSource("ev_neg00001", 1)],
        evidence: [ev],
      },
    });
    mountedWrappers.push(wrapper);

    const baseline = wrapper.find('[data-testid="financial-zero-baseline"]');
    expect(baseline.exists()).toBe(true);
    const zeroY = Number(baseline.attributes("y1"));

    const bars = wrapper.findAll('rect[data-bar-role="net-profit"]');
    expect(bars).toHaveLength(2);

    const negBar = bars.find((b) => b.attributes("data-negative") === "true");
    expect(negBar).toBeDefined();
    const negY = Number(negBar?.attributes("y"));
    const negH = Number(negBar?.attributes("height"));
    expect(negY).toBeGreaterThanOrEqual(zeroY);
    expect(negH).toBeGreaterThan(0);
    expect(negY + negH).toBeGreaterThan(zeroY);

    for (const bar of wrapper.findAll("rect[data-bar-role]")) {
      expect(Number(bar.attributes("height"))).toBeGreaterThanOrEqual(0);
    }
    assertAllSvgNumbersFinite(wrapper);
  });

  it("FIN-08: updates top detail bar on period click/focus and switches annual/all modes", async () => {
    const ev = makeEvidence({
      evidenceId: "ev_int00001",
      rawPayload: {
        provider: "eastmoney",
        market: "a_share",
        ticker: "600519.SH",
        name: "贵州茅台",
        reportingCurrency: "CNY",
        periods: [
          {
            reportDate: "2022-12-31",
            reportType: "2022年报",
            revenue: 1275e8,
            revenueYoY: 16.5,
            netProfit: 627e8,
            netProfitYoY: 19.6,
          },
          {
            reportDate: "2023-12-31",
            reportType: "2023年报",
            revenue: 1505e8,
            revenueYoY: 18.0,
            netProfit: 747e8,
            netProfitYoY: 19.2,
          },
          {
            reportDate: "2024-12-31",
            reportType: "2024年报",
            revenue: 1741e8,
            revenueYoY: 15.7,
            netProfit: 862e8,
            netProfitYoY: 15.4,
          },
          {
            reportDate: "2025-03-31",
            reportType: "2025一季报",
            revenue: 510e8,
            revenueYoY: 10.1,
            netProfit: 265e8,
            netProfitYoY: 9.8,
          },
        ],
      },
    });

    const result = extractFinancialSeries(makeBundle([ev]));
    const wrapper = mount(FinancialTrendChart, {
      props: {
        seriesList: result,
        sources: [makeSource("ev_int00001", 1)],
        evidence: [ev],
      },
    });
    mountedWrappers.push(wrapper);

    // Defaults to annual mode (3 pairs of bars) and highlights latest annual period (2024)
    expect(wrapper.findAll('rect[data-bar-role="revenue"]')).toHaveLength(3);
    expect(wrapper.find('[data-testid="financial-detail-bar"]').text()).toContain("2024年报");

    // Click first period slot (2022)
    await wrapper.find('[data-testid="financial-period-slot-0"]').trigger("click");
    expect(wrapper.find('[data-testid="financial-detail-bar"]').text()).toContain("2022年报");
    expect(wrapper.find('[data-testid="financial-detail-bar"]').text()).toContain("+16.50%");

    // Focus second period slot (2023)
    await wrapper.find('[data-testid="financial-period-slot-1"]').trigger("focus");
    expect(wrapper.find('[data-testid="financial-detail-bar"]').text()).toContain("2023年报");

    // Switch to all periods mode -> 4 bars + mixed period notice
    await wrapper.find('[data-testid="financial-mode-all"]').trigger("click");
    await nextTick();
    expect(wrapper.findAll('rect[data-bar-role="revenue"]')).toHaveLength(4);
    expect(wrapper.find('[data-testid="financial-mixed-period-notice"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="financial-detail-bar"]').text()).toContain("2025一季报");
    expect(wrapper.find('[data-testid="financial-detail-bar"]').text()).toContain("累计");
  });

  it("FIN-10: uses responsive SVG viewBox, print:hidden controls, dark-mode classes, and no protocol jargon", () => {
    const ev = makeEvidence({
      evidenceId: "ev_mob00001",
      rawPayload: {
        provider: "eastmoney",
        market: "a_share",
        ticker: "600519.SH",
        name: "<b>贵州茅台</b>",
        reportingCurrency: "CNY",
        periods: [
          {
            reportDate: "2023-12-31",
            reportType: "2023年报",
            revenue: 1505e8,
            revenueYoY: 18.0,
            netProfit: 747e8,
            netProfitYoY: 19.2,
          },
          {
            reportDate: "2024-12-31",
            reportType: "2024年报",
            revenue: 1741e8,
            revenueYoY: 15.7,
            netProfit: 862e8,
            netProfitYoY: 15.4,
          },
          {
            reportDate: "2025-03-31",
            reportType: "2025一季报",
            revenue: 510e8,
            revenueYoY: 10.1,
            netProfit: 265e8,
            netProfitYoY: 9.8,
          },
        ],
      },
    });

    const result = extractFinancialSeries(makeBundle([ev]));
    const wrapper = mount(FinancialTrendChart, {
      props: {
        seriesList: result,
        sources: [makeSource("ev_mob00001", 1)],
        evidence: [ev],
      },
    });
    mountedWrappers.push(wrapper);

    const svg = wrapper.find('svg[role="img"]');
    expect(svg.attributes("viewBox")).toBe("0 0 640 260");
    expect(svg.classes()).toContain("w-full");
    expect(svg.classes()).toContain("h-auto");
    // No fixed pixel width attribute on svg that could overflow 390px
    expect(svg.attributes("width")).toBeUndefined();

    const modeGroup = wrapper.find('[role="group"][aria-label="报告期口径"]');
    expect(modeGroup.classes()).toContain("print:hidden");

    // No raw markup injected & no internal protocol names leaked
    expect(wrapper.html()).not.toContain("<b>贵州茅台</b>");
    const renderedText = wrapper.text();
    expect(renderedText).toContain("贵州茅台");
    expect(renderedText).not.toContain("eastmoney:fundamentals");
    expect(renderedText).not.toContain("sec:statements");
    expect(renderedText).not.toContain("ev_mob00001");
  });

  it("FIN-11: supports SEC statement=all, isolates currency=null, prefers fuller same-filed row, and classifies HK non-Dec fiscal year by reportType", () => {
    const secAll = makeEvidence({
      evidenceId: "ev_sall0001",
      source: "sec:statements",
      rawPayload: {
        ticker: "MSFT",
        entityName: "Microsoft Corp",
        statement: "all",
        period: "annual",
        periods: [
          // Same filed date, incomplete row (only revenue)
          {
            periodEnd: "2023-06-30",
            fiscalYear: 2023,
            fiscalPeriod: "FY",
            form: "10-K",
            filed: "2023-07-27",
            currency: "USD",
            metrics: { revenue: 211 },
          },
          // Same filed date, fuller row (revenue + netIncome) should win
          {
            periodEnd: "2023-06-30",
            fiscalYear: 2023,
            fiscalPeriod: "FY",
            form: "10-K",
            filed: "2023-07-27",
            currency: "USD",
            metrics: { revenue: 212, netIncome: 72 },
          },
          {
            periodEnd: "2024-06-30",
            fiscalYear: 2024,
            fiscalPeriod: "FY",
            form: "10-K",
            filed: "2024-07-30",
            currency: "USD",
            metrics: { revenue: 245, netIncome: 88 },
          },
        ],
      },
    });
    const secNullCurr = makeEvidence({
      evidenceId: "ev_sall0002",
      source: "sec:statements",
      rawPayload: {
        ticker: "MSFT",
        entityName: "Microsoft Corp",
        statement: "all",
        period: "annual",
        periods: [
          {
            periodEnd: "2023-06-30",
            fiscalYear: 2023,
            fiscalPeriod: "FY",
            form: "10-K",
            filed: "2023-07-27",
            currency: null,
            metrics: { revenue: 210, netIncome: 70 },
          },
          {
            periodEnd: "2024-06-30",
            fiscalYear: 2024,
            fiscalPeriod: "FY",
            form: "10-K",
            filed: "2024-07-30",
            currency: null,
            metrics: { revenue: 240, netIncome: 85 },
          },
        ],
      },
    });
    const hkFiscal = makeEvidence({
      evidenceId: "ev_hkfy0001",
      source: "eastmoney:fundamentals",
      rawPayload: {
        provider: "eastmoney",
        market: "hk_equity",
        ticker: "09988.HK",
        name: "阿里巴巴-W",
        reportingCurrency: null,
        valuationCurrency: "HKD",
        periods: [
          { reportDate: "2023-03-31", reportType: "2023年报", revenue: 8687e8, netProfit: 725e8 },
          { reportDate: "2024-03-31", reportType: "2024年报", revenue: 9412e8, netProfit: 797e8 },
        ],
      },
    });

    const secSeries = extractFinancialSeries(makeBundle([secAll, secNullCurr]), {
      requestedTicker: "MSFT",
    });
    expect(secSeries).toHaveLength(2);
    const usdGroup = secSeries.find((s) => s.currency === "USD");
    const nullGroup = secSeries.find((s) => s.currency === null);
    expect(usdGroup?.currencyUnverified).toBe(false);
    expect(usdGroup?.annualPoints[0]?.revenue).toBe(212);
    expect(usdGroup?.annualPoints[0]?.netProfit).toBe(72);
    expect(nullGroup?.currencyUnverified).toBe(true);
    expect(nullGroup?.annualPoints).toHaveLength(2);

    const hkSeries = extractFinancialSeries(makeBundle([hkFiscal]));
    expect(hkSeries).toHaveLength(1);
    expect(hkSeries[0]?.annualPoints.map((p) => p.periodKind)).toEqual(["annual", "annual"]);
    expect(hkSeries[0]?.annualPoints.map((p) => p.label)).toEqual(["23FY", "24FY"]);
    expect(hkSeries[0]?.currencyUnverified).toBe(true);
  });

  it("FIN-12: guards zero-span SVG axes against NaN, respects valid=false gate, and emits citation/unused evidence events", async () => {
    const zeroSpanSeries: FinancialTrendSeries[] = [
      {
        source: "eastmoney:fundamentals",
        ticker: "TEST",
        name: "零跨度测试",
        currency: "CNY",
        currencyUnverified: false,
        evidenceIds: ["ev_cited001", "ev_unused01"],
        annualPoints: [
          {
            periodKey: "2023-12-31",
            label: "23FY",
            fullLabel: "2023年报 (2023-12-31)",
            reportDate: "2023-12-31",
            periodKind: "annual",
            cumulative: false,
            revenue: 0,
            revenueYoY: 12.5,
            netProfit: 0,
            netProfitYoY: null,
          },
          {
            periodKey: "2024-12-31",
            label: "24FY",
            fullLabel: "2024年报 (2024-12-31)",
            reportDate: "2024-12-31",
            periodKind: "annual",
            cumulative: false,
            revenue: 0,
            revenueYoY: 12.5,
            netProfit: 0,
            netProfitYoY: null,
          },
        ],
        quarterlyPoints: [],
        allPoints: [],
        defaultMode: "annual",
        availableModes: [{ id: "annual", label: "年度" }],
      },
    ];
    const citedSource = makeSource("ev_cited001", 1);
    const unusedRecord = makeEvidence({ evidenceId: "ev_unused01", title: "Unused Financial" });

    // Gate valid=false hides chart completely
    const gated = mount(FinancialTrendChart, {
      props: {
        seriesList: zeroSpanSeries,
        sources: [citedSource],
        evidence: [unusedRecord],
        valid: false,
      },
    });
    mountedWrappers.push(gated);
    expect(gated.find('[data-testid="financial-trend-chart"]').exists()).toBe(false);

    // Valid=true renders finite coordinates and emits both provenance events
    const wrapper = mount(FinancialTrendChart, {
      props: {
        seriesList: zeroSpanSeries,
        sources: [citedSource],
        evidence: [unusedRecord],
        valid: true,
      },
    });
    mountedWrappers.push(wrapper);

    assertAllSvgNumbersFinite(wrapper);

    // Click citation badge -> selectCitation
    await wrapper.find('[data-testid="overview-reference-1"]').trigger("click");
    expect(wrapper.emitted("selectCitation")).toEqual([[citedSource]]);

    // Click unused frozen evidence provenance button -> selectUnusedEvidence
    await wrapper.find('[data-testid="financial-unused-evidence-TEST"]').trigger("click");
    expect(wrapper.emitted("selectUnusedEvidence")).toEqual([[unusedRecord]]);
  });
});

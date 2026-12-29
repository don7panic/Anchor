// @vitest-environment happy-dom
import type {
  DatasourceConfig,
  EvidenceRecord,
  MarketSnapshot,
  ReportBundle,
} from "@anchor/shared";
import { type VueWrapper, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { localizeEvidenceTitle, localizeSourceName } from "../src/components/CitationReference.vue";
import SettingsPage from "../src/components/SettingsPage.vue";
import { isPriceHistorySource, researchReportView } from "../src/utils/adapters/research-report";
import { formatPrice } from "../src/utils/format";

const mountedWrappers: VueWrapper[] = [];

afterEach(() => {
  while (mountedWrappers.length > 0) {
    mountedWrappers.pop()?.unmount();
  }
  document.body.innerHTML = "";
});

describe("USDT currency formatting", () => {
  it("formats USDT prices cleanly without throwing RangeError", () => {
    expect(formatPrice(95000, "USDT")).toBe("USDT 95,000.00");
    expect(formatPrice(0.00123, "usdt")).toBe("USDT 0.0012");
    expect(formatPrice(-12.5, "USDT")).toBe("-USDT 12.50");
  });
});

describe("Free market source localization", () => {
  it("localizes all new free market source names and titles", () => {
    expect(localizeSourceName("tencent:quote")).toBe("腾讯实时行情");
    expect(localizeSourceName("tencent:price_history")).toBe("腾讯历史行情");
    expect(localizeSourceName("eastmoney:quote")).toBe("东方财富实时行情");
    expect(localizeSourceName("eastmoney:price_history")).toBe("东方财富历史行情");
    expect(localizeSourceName("eastmoney:fund_flow")).toBe("东方财富主力资金流");
    expect(localizeSourceName("eastmoney:find_instrument")).toBe("东方财富证券检索");
    expect(localizeSourceName("sina:price_history")).toBe("新浪美股日线行情");
    expect(localizeSourceName("okx:quote")).toBe("OKX 实时行情");
    expect(localizeSourceName("okx:price_history")).toBe("OKX 历史行情");
    expect(localizeSourceName("binance:quote")).toBe("Binance 实时行情");
    expect(localizeSourceName("binance:price_history")).toBe("Binance 历史行情");

    expect(localizeEvidenceTitle("Tencent Finance Price History: 600519.SS")).toBe(
      "腾讯历史行情 · 600519.SS",
    );
    expect(localizeEvidenceTitle("Eastmoney Fund Flow: 600519.SS")).toBe(
      "东方财富主力资金流 · 600519.SS",
    );
    expect(localizeEvidenceTitle("Eastmoney Instrument Search")).toBe("东方财富证券标的检索");
    expect(localizeEvidenceTitle("Sina Finance Price History: AAPL")).toBe(
      "新浪美股日线行情 · AAPL",
    );
    expect(localizeEvidenceTitle("OKX Quote: BTC-USD")).toBe("OKX 实时行情 · BTC-USD");
    expect(localizeEvidenceTitle("Binance Price History: BTC-USD")).toBe(
      "Binance 历史行情 · BTC-USD",
    );
  });
});

describe("SettingsPage freeMarketSources rendering", () => {
  it("renders read-only cards for all freeMarketSources", () => {
    const datasources: DatasourceConfig = {
      yahoo: { enabled: true },
      longport: { enabled: false, configured: false, masked: "" },
      freeMarketSources: [
        {
          id: "tencent",
          name: "腾讯行情 (Tencent)",
          enabled: true,
          markets: ["A股", "港股"],
          capabilities: ["实时报价", "双列复权日线"],
          description: "免密钥沪深 A 股与港股实时报价及不复权/后复权日线（首选主源）。",
        },
        {
          id: "eastmoney",
          name: "东方财富 (Eastmoney)",
          enabled: true,
          markets: ["A股", "港股", "美股"],
          capabilities: ["实时报价", "双列复权K线", "中文搜索", "主力资金流"],
          description: "免密钥沪深京 A 股与港股行情、多周期复权 K 线、中文检索及五档主力资金流。",
        },
        {
          id: "sina",
          name: "新浪财经 (Sina)",
          enabled: true,
          markets: ["美股"],
          capabilities: ["美股日线兜底"],
          description: "美股不复权日线免费兜底行情源。",
        },
        {
          id: "okx",
          name: "OKX 公开行情",
          enabled: true,
          markets: ["加密货币"],
          capabilities: ["实时报价", "历史K线"],
          description: "免密钥加密货币 USDT 现货公开报价与 K 线。",
        },
        {
          id: "binance",
          name: "Binance 公开行情",
          enabled: true,
          markets: ["加密货币"],
          capabilities: ["实时报价", "历史K线"],
          description: "免密钥加密货币 USDT 现货公开报价与多周期 K 线。",
        },
      ],
    };

    const wrapper = mount(SettingsPage, {
      props: { activeTab: "mcp", preflight: null, datasources },
    });
    mountedWrappers.push(wrapper);

    const section = wrapper.find('[data-testid="datasource-free-sources-section"]');
    expect(section.exists()).toBe(true);
    expect(section.text()).toContain("免配置");
    expect(section.text()).toContain("自动降级");
    for (const id of ["tencent", "eastmoney", "sina", "okx", "binance"]) {
      expect(section.find(`[data-testid="free-market-source-${id}"]`).exists()).toBe(true);
    }
  });
});

describe("researchReportView multi-source controlled price history", () => {
  it("recognizes all controlled price history sources and attaches risk provenance", () => {
    for (const src of [
      "yahoo:price_history",
      "tencent:price_history",
      "eastmoney:price_history",
      "sina:price_history",
      "okx:price_history",
      "binance:price_history",
    ]) {
      expect(isPriceHistorySource(src)).toBe(true);
    }
    expect(isPriceHistorySource("unknown:price_history")).toBe(false);

    const date = "2026-12-19T12:00:00Z";
    const hid = "ev_aa11bb22";
    const rid = "ev_cc33dd44";
    const historySnapshot: MarketSnapshot = {
      kind: "history",
      symbol: "600519.SS",
      currency: "CNY",
      asOf: date,
      evidenceId: hid,
      series: [
        { date: "2026-12-18", close: 1500 },
        { date: "2026-12-19", close: 1520 },
      ],
      adjustedSeries: [
        { date: "2026-12-18", close: 1500, status: "final" },
        { date: "2026-12-19", close: 1520, status: "provisional" },
      ],
    };
    const frozenEvidence: EvidenceRecord[] = [
      {
        evidenceId: hid,
        sessionId: "s1",
        kind: "data",
        source: "tencent:price_history",
        title: "Tencent Finance Price History: 600519.SS",
        asOf: date,
        summary: "Tencent history",
        rawPayload: {},
        contentHash: hid,
        createdAt: date,
      },
      {
        evidenceId: rid,
        sessionId: "s1",
        kind: "compute",
        source: "quant:risk",
        title: "Risk Metrics (600519.SS)",
        asOf: date,
        summary: "Risk metrics",
        rawPayload: {
          from: "2026-12-18",
          to: "2026-12-19",
          volatility_pct: 18.4,
          max_drawdown: { depth_pct: -6.2 },
          inputEvidenceIds: [hid],
          riskPriceHistoryEvidenceId: hid,
          priceInputs: [
            {
              evidenceId: hid,
              priceBasis: "split_dividend_adjusted",
              lastBarStatus: "provisional",
              observationCount: 2,
            },
          ],
        },
        contentHash: rid,
        createdAt: date,
      },
    ];
    const reportBundle: ReportBundle = {
      schemaVersion: 1,
      sessionId: "s1",
      title: "茅台研究",
      markdown: "风险测算 [ev_cc33dd44] 与走势 [ev_aa11bb22]",
      frozenEvidence,
      audit: { validCitations: [rid, hid], unusedEvidenceIds: [], missingCitations: [] },
      marketSnapshots: [historySnapshot],
      researchOverview: {
        version: 1,
        riskExecution: {
          scenarios: [],
          rules: [],
          riskMetricRefs: [rid],
        },
      },
    };

    const view = researchReportView(reportBundle, { ticker: "600519.SS" });
    expect(view.markets).toHaveLength(1);
    expect(view.markets[0]?.histories).toHaveLength(1);
    expect(view.riskCalculations).toHaveLength(1);
    expect(view.riskCalculations[0]?.priceHistory?.evidenceId).toBe(hid);
    expect(view.riskCalculations[0]?.priceBasis).toBe("split_dividend_adjusted");
  });
});

import type { EvidenceRecord } from "@anchor/shared";
import { expect, it } from "vitest";
import {
  eventView,
  evidenceView,
  inferQuantCalcMetricLabel,
  reportView,
} from "../src/server/evidence-view.js";

const record: EvidenceRecord = {
  evidenceId: "ev_aaaa1111",
  sessionId: "test",
  kind: "data",
  source: "yahoo:quote",
  title: "Quote",
  summary: "Quote",
  asOf: "2026-01-01",
  createdAt: "2026-01-01",
  contentHash: "hash",
  url: "https://finance.yahoo.com/quote/AAPL",
  rawPayload: {
    price: 123.45,
    currency: "USD",
    token: "fixture-secret",
    extra: { account: 1234 },
    marketCap: "https://private.example/connection",
  },
};
it("projects numeric public quote values without modifying stored evidence", () => {
  expect(evidenceView(record).rawPayload).toEqual({ price: 123.45, currency: "USD" });
  expect(evidenceView(record).url).toBe(record.url);
  expect(record.rawPayload).toHaveProperty("token", "fixture-secret");
});
it("unknown payload and private link are not exposed", () => {
  expect(
    evidenceView({
      ...record,
      source: "unknown",
      url: "https://finance.yahoo.com/quote/AAPL?token=fixture-secret",
    }),
  ).toMatchObject({ rawPayload: null, url: null });
});
it("projects only a valid risk price provenance reference on a risk computation", () => {
  const risk: EvidenceRecord = {
    ...record,
    kind: "compute",
    source: "quant:risk",
    rawPayload: {
      riskPriceHistoryEvidenceId: record.evidenceId,
      inputEvidenceIds: [record.evidenceId],
      volatility_pct: 12,
    },
  };
  expect(evidenceView(risk).rawPayload).toMatchObject({
    riskPriceHistoryEvidenceId: record.evidenceId,
  });
  expect(evidenceView({ ...risk, source: "quant:calc" }).rawPayload).not.toHaveProperty(
    "riskPriceHistoryEvidenceId",
  );
  expect(
    evidenceView({
      ...risk,
      rawPayload: { riskPriceHistoryEvidenceId: "private-value", volatility_pct: 12 },
    }).rawPayload,
  ).toEqual({ volatility_pct: 12 });
});
it("projects only native RSI latest values and dates without exposing other indicator payloads", () => {
  const latest = { value: 45.17463878739888, date: "2026-12-18" };
  const rsi = { name: "rsi", periods: [14], lines: [{ column: "rsi_14", latest }] };
  const indicator: EvidenceRecord = {
    ...record,
    kind: "compute",
    source: "quant:indicators",
    rawPayload: {
      from: "2026-10-01",
      to: latest.date,
      inputEvidenceIds: [record.evidenceId],
      results: [
        { name: "sma", periods: [20], lines: [{ column: "sma_20", latest }] },
        {
          ...rsi,
          definition: "private-string",
          lines: [{ ...rsi.lines[0], latest: { ...latest, hidden: 999 }, facts: { value: 777 } }],
        },
        { ...rsi, periods: [21] },
        { ...rsi, lines: [{ column: "rsi_14", latest: { ...latest, date: "2026-02-30" } }] },
        {
          ...rsi,
          lines: [{ column: "rsi_14", latest: { ...latest, value: "45.17463878739888" } }],
        },
      ],
      columns: { rsi_14: [1, 2, latest.value] },
      secret: "fixture-secret",
    },
  };
  const expected = {
    from: "2026-10-01",
    to: latest.date,
    inputEvidenceIds: [record.evidenceId],
    results: [rsi],
  };
  expect(evidenceView(indicator).rawPayload).toEqual(expected);
  expect(indicator.rawPayload).toHaveProperty("columns");
  expect(evidenceView({ ...indicator, source: "quant:series" }).rawPayload).not.toHaveProperty(
    "results",
  );
  expect(evidenceView({ ...indicator, kind: "data" }).rawPayload).toBeNull();
  expect(
    eventView(
      {
        type: "evidence.recorded",
        seq: 1,
        schemaVersion: 1,
        timestamp: indicator.createdAt,
        sessionId: indicator.sessionId,
        evidenceId: indicator.evidenceId,
        kind: indicator.kind,
        source: indicator.source,
        title: indicator.title,
        summary: indicator.summary,
        asOf: indicator.asOf,
      },
      indicator,
    ).rawPayload,
  ).toEqual(expected);
});
it("uses the same projection in live or replay evidence events", () => {
  expect(
    eventView(
      {
        type: "evidence.recorded",
        seq: 1,
        schemaVersion: 1,
        timestamp: record.createdAt,
        sessionId: record.sessionId,
        evidenceId: record.evidenceId,
        kind: record.kind,
        source: record.source,
        title: record.title,
        summary: record.summary,
        asOf: record.asOf,
      },
      record,
    ),
  ).toMatchObject({ rawPayload: { price: 123.45, currency: "USD" } });
});

it("projects audited macro series fields and rejects unsafe source URLs", () => {
  const macro: EvidenceRecord = {
    ...record,
    source: "macro:series",
    title: "CPI",
    rawPayload: {
      seriesId: "CUSR0000SA0",
      title: "CPI-U all items",
      source: "BLS",
      frequency: "monthly",
      unit: "index",
      periods: [
        {
          period: "2026-M10",
          date: "2026-10-01",
          value: 325,
          observationAt: "2026-10-01T00:00:00.000Z",
          releaseAt: "2026-11-12T13:30:00.000Z",
          secret: "hidden",
        },
        {
          period: "2026-M09",
          date: "2026-09-01",
          value: 324,
          observationAt: "2026-09-01T00:00:00.000Z",
          releaseAt: "not-a-timestamp",
        },
      ],
      coverage: {
        requested: 1,
        returned: 1,
        missingPeriods: [],
        releaseTimeKnown: false,
        secret: true,
      },
      sourceUrl: "https://api.bls.gov/publicAPI/v2/timeseries/data/",
      asOf: "2026-12-21T20:00:00.000Z",
      token: "hidden",
    },
  };
  expect(evidenceView(macro).rawPayload).toEqual({
    seriesId: "CUSR0000SA0",
    title: "CPI-U all items",
    source: "BLS",
    frequency: "monthly",
    unit: "index",
    periods: [
      {
        period: "2026-M10",
        date: "2026-10-01",
        value: 325,
        observationAt: "2026-10-01T00:00:00.000Z",
        releaseAt: "2026-11-12T13:30:00.000Z",
      },
    ],
    coverage: { requested: 1, returned: 1, missingPeriods: [], releaseTimeKnown: false },
    sourceUrl: "https://api.bls.gov/publicAPI/v2/timeseries/data/",
    asOf: "2026-12-21T20:00:00.000Z",
  });
  expect(
    evidenceView({
      ...macro,
      rawPayload: { ...macro.rawPayload, sourceUrl: "https://evil.example/public" },
    }).rawPayload,
  ).toBeNull();
  const event = eventView(
    {
      type: "evidence.recorded",
      seq: 2,
      schemaVersion: 1,
      timestamp: macro.createdAt,
      sessionId: macro.sessionId,
      evidenceId: macro.evidenceId,
      kind: macro.kind,
      source: macro.source,
      title: macro.title,
      summary: macro.summary,
      asOf: macro.asOf,
    },
    macro,
  );
  expect(event.rawPayload).toMatchObject({
    periods: [{ releaseAt: "2026-11-12T13:30:00.000Z" }],
  });
  const frozen = reportView({
    schemaVersion: 1,
    sessionId: macro.sessionId,
    markdown: "[ev_aaaa1111]",
    frozenEvidence: [macro],
    audit: { validCitations: [macro.evidenceId], missingCitations: [], unusedEvidenceIds: [] },
  });
  expect(frozen.frozenEvidence[0]?.rawPayload).toMatchObject({
    periods: [{ releaseAt: "2026-11-12T13:30:00.000Z" }],
  });
});

it("TC-DATE-03: preserves valid dcfInputs dates and rejects invalid Gregorian dates", () => {
  const dcfRecord: EvidenceRecord = {
    ...record,
    kind: "compute",
    source: "quant:dcf",
    rawPayload: {
      enterprise_value: 1_000_000,
      inputEvidenceIds: [record.evidenceId],
      dcfInputs: {
        cik: "0000320193",
        ticker: "AAPL",
        currency: "USD",
        start: "2024-01-01",
        end: "2024-12-31",
        interestClassification: "operating",
        interestBasis: "us_gaap_interest_paid_net",
        actuals: [
          {
            name: "operatingCashFlow",
            evidenceId: record.evidenceId,
            path: "periods[0].metrics.operatingCashFlow",
            value: 100_000,
            asOf: "2026-01-01T00:00:00Z",
            end: "2024-12-31",
            sources: [{ unit: "USD", end: "2024-12-31", value: 100_000 }],
            usable: true,
          },
        ],
        assumptions: [{ name: "tax_rate_pct", value: 21, asOf: "2026-01-01T00:00:00Z" }],
      },
    },
  };

  const projected = evidenceView(dcfRecord).rawPayload as Record<string, unknown>;
  expect(projected.dcfInputs).toMatchObject({
    cik: "0000320193",
    ticker: "AAPL",
    start: "2024-01-01",
    end: "2024-12-31",
    actuals: [
      {
        name: "operatingCashFlow",
        end: "2024-12-31",
        usable: true,
      },
    ],
  });

  // Invalid Gregorian date must be rejected
  const invalidDateDcf: EvidenceRecord = {
    ...dcfRecord,
    rawPayload: {
      ...(dcfRecord.rawPayload as Record<string, unknown>),
      dcfInputs: {
        ...((dcfRecord.rawPayload as Record<string, unknown>).dcfInputs as Record<string, unknown>),
        end: "2024-02-30",
      },
    },
  };
  expect(evidenceView(invalidDateDcf).rawPayload).not.toHaveProperty("dcfInputs");
});

it("TC-PROJ-01: projects FRED macro:series with quarterly/weekly frequencies, new units, and whitelisted FRED URLs", () => {
  const fredGdpc1: EvidenceRecord = {
    ...record,
    source: "macro:series",
    title: "Macro Series: GDPC1",
    url: "https://fred.stlouisfed.org/graph/fredgraph.csv?id=GDPC1",
    rawPayload: {
      seriesId: "GDPC1",
      title: "Real Gross Domestic Product",
      source: "FRED",
      frequency: "quarterly",
      unit: "billions_chained_2017_usd",
      periods: [
        {
          period: "2026-01-01",
          date: "2026-01-01",
          value: 23456.7,
          observationAt: "2026-01-01T00:00:00.000Z",
          releaseAt: null,
        },
        {
          period: "2026-02-30",
          date: "2026-02-30",
          value: 99999,
          observationAt: "2026-02-30T00:00:00.000Z",
          releaseAt: null,
        },
      ],
      coverage: {
        requested: 20,
        returned: 1,
        missingPeriods: [],
        releaseTimeKnown: false,
      },
      sourceUrl: "https://fred.stlouisfed.org/graph/fredgraph.csv?id=GDPC1",
      asOf: "2026-12-24T00:00:00.000Z",
      secret: "drop-me",
    },
  };

  const view = evidenceView(fredGdpc1);
  expect(view.url).toBe("https://fred.stlouisfed.org/graph/fredgraph.csv?id=GDPC1");
  expect(view.rawPayload).toEqual({
    seriesId: "GDPC1",
    title: "Real Gross Domestic Product",
    source: "FRED",
    frequency: "quarterly",
    unit: "billions_chained_2017_usd",
    periods: [
      {
        period: "2026-01-01",
        date: "2026-01-01",
        value: 23456.7,
        observationAt: "2026-01-01T00:00:00.000Z",
        releaseAt: null,
      },
    ],
    coverage: { requested: 20, returned: 1, missingPeriods: [], releaseTimeKnown: false },
    sourceUrl: "https://fred.stlouisfed.org/graph/fredgraph.csv?id=GDPC1",
    asOf: "2026-12-24T00:00:00.000Z",
  });

  // Extra query parameter on FRED URL is rejected
  expect(
    evidenceView({
      ...fredGdpc1,
      url: "https://fred.stlouisfed.org/graph/fredgraph.csv?id=GDPC1&evil=1",
      rawPayload: {
        ...(fredGdpc1.rawPayload as Record<string, unknown>),
        sourceUrl: "https://fred.stlouisfed.org/graph/fredgraph.csv?id=GDPC1&evil=1",
      },
    }),
  ).toMatchObject({ url: null, rawPayload: null });

  // Cross-series URL forgery is rejected
  expect(
    evidenceView({
      ...fredGdpc1,
      rawPayload: {
        ...(fredGdpc1.rawPayload as Record<string, unknown>),
        sourceUrl: "https://fred.stlouisfed.org/graph/fredgraph.csv?id=T10Y2Y",
      },
    }).rawPayload,
  ).toBeNull();

  // Unit tampering is rejected
  expect(
    evidenceView({
      ...fredGdpc1,
      rawPayload: {
        ...(fredGdpc1.rawPayload as Record<string, unknown>),
        unit: "percent",
      },
    }).rawPayload,
  ).toBeNull();
});

it("TC-PROJ-02: projects yahoo:markets with strict whitelist, termStructure, and strips free-text/XSS fields", () => {
  const marketsRecord: EvidenceRecord = {
    ...record,
    source: "yahoo:markets",
    title: "Yahoo Finance Market View",
    url: "https://finance.yahoo.com/markets/",
    rawPayload: {
      view: "preset",
      sampleScope: {
        kind: "vix_term_structure",
        requested: ["^VIX9D", "^VIX", "^VIX3M", "^VIX6M", "^VIX1Y"],
        returned: 2,
        limit: 25,
        injected: "<script>alert(1)</script>",
      },
      observedAt: "2026-12-24T15:00:00.000Z",
      rows: [
        {
          symbol: "^VIX",
          shortName: "<img src=x onerror=alert(1)>",
          price: 15.5,
          currency: "USD",
          changePercent: -2.1,
          marketCap: null,
          observedAt: "2026-12-24T15:00:00.000Z",
          secret: "hidden",
        },
        {
          symbol: "^VIX3M",
          shortName: "CBOE 3M VIX",
          price: 18.2,
          currency: "USD",
          changePercent: -1.0,
          marketCap: null,
          observedAt: "2026-12-24T15:00:00.000Z",
        },
      ],
      coverage: {
        fields: ["symbol", "price"],
        missingSymbols: ["^VIX9D", "^VIX6M", "^VIX1Y"],
        complete: false,
      },
      sourceUrl: "https://finance.yahoo.com/markets/",
      asOf: "2026-12-24T15:05:00.000Z",
      termStructure: {
        regime: "contango",
        frontSymbol: "^VIX",
        backSymbol: "^VIX3M",
        frontValue: 15.5,
        backValue: 18.2,
        spread: 2.7,
        slopePct: 17.4194,
        points: [
          { symbol: "^VIX9D", tenorDays: 9, value: null },
          { symbol: "^VIX", tenorDays: 30, value: 15.5 },
          { symbol: "^VIX3M", tenorDays: 90, value: 18.2 },
          { symbol: "^VIX6M", tenorDays: 180, value: null },
          { symbol: "^VIX1Y", tenorDays: 365, value: null },
        ],
        xss: "<script>evil()</script>",
      },
      extra: "drop-me",
    },
  };

  const view = evidenceView(marketsRecord);
  expect(view.url).toBe("https://finance.yahoo.com/markets/");
  expect(view.rawPayload).toEqual({
    view: "preset",
    sampleScope: {
      kind: "vix_term_structure",
      requested: ["^VIX9D", "^VIX", "^VIX3M", "^VIX6M", "^VIX1Y"],
      returned: 2,
      limit: 25,
    },
    observedAt: "2026-12-24T15:00:00.000Z",
    rows: [
      {
        symbol: "^VIX",
        price: 15.5,
        currency: "USD",
        changePercent: -2.1,
        marketCap: null,
        observedAt: "2026-12-24T15:00:00.000Z",
      },
      {
        symbol: "^VIX3M",
        price: 18.2,
        currency: "USD",
        changePercent: -1.0,
        marketCap: null,
        observedAt: "2026-12-24T15:00:00.000Z",
      },
    ],
    coverage: {
      missingSymbols: ["^VIX9D", "^VIX6M", "^VIX1Y"],
      complete: false,
    },
    sourceUrl: "https://finance.yahoo.com/markets/",
    asOf: "2026-12-24T15:05:00.000Z",
    termStructure: {
      regime: "contango",
      frontSymbol: "^VIX",
      backSymbol: "^VIX3M",
      frontValue: 15.5,
      backValue: 18.2,
      spread: 2.7,
      slopePct: 17.4194,
      points: [
        { symbol: "^VIX9D", tenorDays: 9, value: null },
        { symbol: "^VIX", tenorDays: 30, value: 15.5 },
        { symbol: "^VIX3M", tenorDays: 90, value: 18.2 },
        { symbol: "^VIX6M", tenorDays: 180, value: null },
        { symbol: "^VIX1Y", tenorDays: 365, value: null },
      ],
    },
  });

  // Rejects unsafe sampleScope.kind
  expect(
    evidenceView({
      ...marketsRecord,
      rawPayload: {
        ...(marketsRecord.rawPayload as Record<string, unknown>),
        sampleScope: {
          kind: "yahoo_screener:<script>bad</script>",
          requested: ["^VIX"],
          returned: 1,
          limit: 25,
        },
      },
    }).rawPayload,
  ).toBeNull();

  // Accepts valid yahoo_screener kind and rejects untrusted sourceUrl
  expect(
    evidenceView({
      ...marketsRecord,
      rawPayload: {
        ...(marketsRecord.rawPayload as Record<string, unknown>),
        view: "screener",
        sampleScope: {
          kind: "yahoo_screener:most_actives",
          requested: ["^VIX"],
          returned: 1,
          limit: 25,
        },
        termStructure: undefined,
      },
    }).rawPayload,
  ).toMatchObject({
    view: "screener",
    sampleScope: { kind: "yahoo_screener:most_actives" },
  });

  expect(
    evidenceView({
      ...marketsRecord,
      rawPayload: {
        ...(marketsRecord.rawPayload as Record<string, unknown>),
        sourceUrl: "https://evil.example/markets/",
      },
    }).rawPayload,
  ).toBeNull();
});

it("TC-A5: preserves Longbridge financial report indicator metadata fields in evidenceView", () => {
  const longportFinancial: EvidenceRecord = {
    ...record,
    source: "longport:financial_report_latest",
    title: "Longbridge Financial Report: 0700.HK",
    url: null,
    rawPayload: {
      currency: "CNY",
      report_date: "2026-09-30",
      fiscal_year: 2026,
      period: "Q3",
      period_type: "quarterly",
      statement_type: "income_statement",
      indicators: [
        {
          indicator_name: "营业收入",
          name: "Revenue",
          code: "total_revenue",
          indicator_value: 167193000000,
          yoy: 0.082,
          unit: "CNY",
          secret_token: "must-be-stripped",
        },
      ],
      secret_blob: "must-be-stripped",
    },
  };

  const projected = evidenceView(longportFinancial).rawPayload as Record<string, unknown>;
  expect(projected).toEqual({
    currency: "CNY",
    report_date: "2026-09-30",
    fiscal_year: 2026,
    period: "Q3",
    period_type: "quarterly",
    statement_type: "income_statement",
    indicators: [
      {
        indicator_name: "营业收入",
        name: "Revenue",
        code: "total_revenue",
        indicator_value: 167193000000,
        yoy: 0.082,
        unit: "CNY",
      },
    ],
  });
});

it("EV-04: projects multi-source quotes, unadjusted/USDT histories, and enforces official HTTPS publicUrl whitelist", () => {
  const okxQuote: EvidenceRecord = {
    ...record,
    source: "okx:quote",
    title: "OKX Quote: BTC-USD",
    url: "https://www.okx.com/trade-spot/btc-usdt",
    rawPayload: {
      price: 95_000.25,
      currency: "USDT",
      changePercent: 1.5,
      asOf: "2026-12-29T10:00:00.000Z",
      secret: "drop-me",
      freeText: "<script>alert(1)</script>",
    },
  };
  expect(evidenceView(okxQuote)).toMatchObject({
    url: "https://www.okx.com/trade-spot/btc-usdt",
    rawPayload: {
      price: 95_000.25,
      currency: "USDT",
      changePercent: 1.5,
      asOf: "2026-12-29T10:00:00.000Z",
    },
  });

  const sinaHistory: EvidenceRecord = {
    ...record,
    source: "sina:price_history",
    title: "Sina Finance Price History: AAPL",
    url: "https://stock.finance.sina.com.cn/usstock/quotes/AAPL.html",
    rawPayload: {
      currency: "USD",
      priceBasis: "unadjusted",
      interval: "1d",
      dates: ["2026-12-28"],
      closes: [240.5],
      asOf: "2026-12-28T21:00:00.000Z",
      leaked: "hidden",
    },
  };
  expect(evidenceView(sinaHistory)).toMatchObject({
    url: "https://stock.finance.sina.com.cn/usstock/quotes/AAPL.html",
    rawPayload: {
      currency: "USD",
      priceBasis: "unadjusted",
      interval: "1d",
      dates: ["2026-12-28"],
      closes: [240.5],
      asOf: "2026-12-28T21:00:00.000Z",
    },
  });

  const allowedUrls: Array<[string, string]> = [
    ["tencent:quote", "https://gu.qq.com/sh600519"],
    ["tencent:price_history", "https://gu.qq.com/hk00700"],
    ["eastmoney:quote", "https://quote.eastmoney.com/sh600519.html"],
    ["eastmoney:price_history", "https://quote.eastmoney.com/hk/00700.html"],
    ["eastmoney:quote", "https://quote.eastmoney.com/us/BRK-B.html"],
    ["binance:quote", "https://www.binance.com/en/trade/BTC_USDT"],
    ["binance:price_history", "https://www.binance.com/en/trade/ETH_USDT"],
  ];
  for (const [source, url] of allowedUrls) {
    const view = evidenceView({
      ...record,
      source,
      url,
      rawPayload: { price: 100, currency: "CNY", secret: "drop" },
    });
    expect(view.url).toBe(url);
    expect(view.rawPayload).not.toHaveProperty("secret");
  }

  const disallowedUrls = [
    "http://gu.qq.com/sh600519",
    "javascript:alert(1)",
    "https://evil.example/sh600519",
    "https://gu.qq.com/sh600519?token=1",
    "https://quote.eastmoney.com/us/../etc.html",
    "https://stock.finance.sina.com.cn/usstock/quotes/..html",
    "https://www.okx.com:8443/trade-spot/btc-usdt",
    "https://user:pass@www.binance.com/en/trade/BTC_USDT",
    "https://data.eastmoney.com/zjlx/600519.html#frag",
  ];
  for (const badUrl of disallowedUrls) {
    expect(evidenceView({ ...okxQuote, url: badUrl }).url).toBeNull();
  }
});

it("EV-04: projects eastmoney:fund_flow with strict whitelist and strips free text / unsafe URLs", () => {
  const fundFlow: EvidenceRecord = {
    ...record,
    source: "eastmoney:fund_flow",
    title: "Eastmoney Fund Flow: 600519.SS",
    url: "https://data.eastmoney.com/zjlx/600519.html",
    rawPayload: {
      provider: "eastmoney",
      ticker: "600519.SS",
      secid: "1.600519",
      name: "<script>alert(1)</script>贵州茅台",
      currency: "CNY",
      period: "daily",
      days: 30,
      rows: [
        {
          time: "2026-12-28",
          mainNetInflow: 120_000_000,
          smallNetInflow: -50_000_000,
          mediumNetInflow: -70_000_000,
          largeNetInflow: 40_000_000,
          superLargeNetInflow: 80_000_000,
          mainNetInflowPct: 3.2,
          smallNetInflowPct: -1.1,
          mediumNetInflowPct: -2.1,
          largeNetInflowPct: 1.0,
          superLargeNetInflowPct: 2.2,
          close: 1520.5,
          changePct: 1.12,
          injected: "<img src=x>",
        },
        {
          time: "2026-02-30",
          mainNetInflow: 1,
          smallNetInflow: 1,
          mediumNetInflow: 1,
          largeNetInflow: 1,
          superLargeNetInflow: 1,
        },
        {
          time: "2026-12-29",
          mainNetInflow: Number.NaN,
          smallNetInflow: 0,
          mediumNetInflow: 0,
          largeNetInflow: 0,
          superLargeNetInflow: 0,
        },
      ],
      summary: {
        pointCount: 1,
        totalMainNetInflow: 120_000_000,
        totalSmallNetInflow: -50_000_000,
        totalMediumNetInflow: -70_000_000,
        totalLargeNetInflow: 40_000_000,
        totalSuperLargeNetInflow: 80_000_000,
        latestMainNetInflow: 120_000_000,
        latestTime: "2026-12-28",
        averageMainNetInflow: 120_000_000,
        positiveMainDays: 1,
        negativeMainDays: 0,
        secretNote: "strip-me",
      },
      asOf: "2026-12-29T07:00:00.000Z",
      sourceUrl: "https://data.eastmoney.com/zjlx/600519.html",
      coverage: {
        source: "eastmoney:fund_flow",
        requestedDays: 30,
        returnedPoints: 1,
        droppedMalformedRows: 0,
        empty: false,
        gapReason: null,
        extra: "strip-me",
      },
      secretToken: "must-not-leak",
    },
  };

  const view = evidenceView(fundFlow);
  expect(view.url).toBe("https://data.eastmoney.com/zjlx/600519.html");
  expect(view.rawPayload).toEqual({
    provider: "eastmoney",
    ticker: "600519.SS",
    secid: "1.600519",
    currency: "CNY",
    period: "daily",
    days: 30,
    rows: [
      {
        time: "2026-12-28",
        mainNetInflow: 120_000_000,
        smallNetInflow: -50_000_000,
        mediumNetInflow: -70_000_000,
        largeNetInflow: 40_000_000,
        superLargeNetInflow: 80_000_000,
        mainNetInflowPct: 3.2,
        smallNetInflowPct: -1.1,
        mediumNetInflowPct: -2.1,
        largeNetInflowPct: 1.0,
        superLargeNetInflowPct: 2.2,
        close: 1520.5,
        changePct: 1.12,
      },
    ],
    summary: {
      pointCount: 1,
      totalMainNetInflow: 120_000_000,
      totalSmallNetInflow: -50_000_000,
      totalMediumNetInflow: -70_000_000,
      totalLargeNetInflow: 40_000_000,
      totalSuperLargeNetInflow: 80_000_000,
      latestMainNetInflow: 120_000_000,
      latestTime: "2026-12-28",
      averageMainNetInflow: 120_000_000,
      positiveMainDays: 1,
      negativeMainDays: 0,
    },
    asOf: "2026-12-29T07:00:00.000Z",
    sourceUrl: "https://data.eastmoney.com/zjlx/600519.html",
    coverage: {
      source: "eastmoney:fund_flow",
      requestedDays: 30,
      returnedPoints: 1,
      droppedMalformedRows: 0,
      empty: false,
      gapReason: null,
    },
  });
  expect(JSON.stringify(view.rawPayload)).not.toContain("script");
  expect(JSON.stringify(view.rawPayload)).not.toContain("must-not-leak");

  // Minute cadence + HK URL also works
  const hkMin = evidenceView({
    ...fundFlow,
    url: "https://quote.eastmoney.com/hk/00700.html",
    rawPayload: {
      ...(fundFlow.rawPayload as Record<string, unknown>),
      ticker: "0700.HK",
      secid: "116.00700",
      currency: "HKD",
      period: "min",
      rows: [
        {
          time: "2026-12-28 10:30",
          mainNetInflow: 10,
          smallNetInflow: 1,
          mediumNetInflow: 2,
          largeNetInflow: 3,
          superLargeNetInflow: 4,
        },
        {
          time: "2026-12-28 25:99",
          mainNetInflow: 10,
          smallNetInflow: 1,
          mediumNetInflow: 2,
          largeNetInflow: 3,
          superLargeNetInflow: 4,
        },
      ],
      summary: {
        ...((fundFlow.rawPayload as Record<string, unknown>).summary as Record<string, unknown>),
        latestTime: "2026-12-28 10:30",
      },
      sourceUrl: "https://quote.eastmoney.com/hk/00700.html",
    },
  });
  expect(hkMin.url).toBe("https://quote.eastmoney.com/hk/00700.html");
  expect((hkMin.rawPayload as { rows: unknown[] }).rows).toHaveLength(1);

  // Spoofed URL or invalid currency rejected
  expect(
    evidenceView({
      ...fundFlow,
      rawPayload: {
        ...(fundFlow.rawPayload as Record<string, unknown>),
        sourceUrl: "https://evil.example/zjlx/600519.html",
      },
    }).rawPayload,
  ).toBeNull();
  expect(
    evidenceView({
      ...fundFlow,
      rawPayload: {
        ...(fundFlow.rawPayload as Record<string, unknown>),
        currency: "USD",
      },
    }).rawPayload,
  ).toBeNull();
});

it("EV-04: projects eastmoney:find_instrument with strict whitelist and fixed official sourceUrl", () => {
  const searchRecord: EvidenceRecord = {
    ...record,
    source: "eastmoney:find_instrument",
    title: "Eastmoney Instrument Search",
    url: "https://quote.eastmoney.com/center/",
    asOf: "2026-01-01T00:00:00.000Z",
    rawPayload: {
      provider: "eastmoney",
      query: "茅台",
      collectedAt: "2026-12-29T08:00:00.000Z",
      asOf: "2026-12-29T08:00:00.000Z",
      asOfBasis: "collection_time",
      limit: 12,
      sourceUrl: "https://quote.eastmoney.com/center/",
      results: [
        {
          symbol: "600519.SS",
          name: "贵州茅台",
          exchange: "SSE",
          market: "a_share",
          secret: "drop-me",
        },
        { symbol: "600519.SS", name: "Duplicate", exchange: "SSE" },
        { symbol: "0700.HK", name: "<script>bad</script>", exchange: "HKEX", market: "evil" },
        { symbol: "../evil", name: "Traversal", exchange: "SSE" },
      ],
      gaps: ["result_limit", "unknown_gap"],
      leaked: "hidden",
    },
  };

  const view = evidenceView(searchRecord);
  expect(view.url).toBe("https://quote.eastmoney.com/center/");
  expect(view.asOf).toBe("2026-12-29T08:00:00.000Z");
  expect(view.rawPayload).toEqual({
    provider: "eastmoney",
    query: "茅台",
    collectedAt: "2026-12-29T08:00:00.000Z",
    asOf: "2026-12-29T08:00:00.000Z",
    asOfBasis: "collection_time",
    limit: 12,
    sourceUrl: "https://quote.eastmoney.com/center/",
    results: [
      { symbol: "600519.SS", name: "贵州茅台", exchange: "SSE", market: "a_share" },
      { symbol: "0700.HK", name: null, exchange: "HKEX" },
    ],
    gaps: ["search_coverage_unknown", "result_limit"],
  });

  // Spoofed sourceUrl or XSS query rejected
  expect(
    evidenceView({
      ...searchRecord,
      rawPayload: {
        ...(searchRecord.rawPayload as Record<string, unknown>),
        sourceUrl: "https://evil.example/center/",
      },
    }).rawPayload,
  ).toBeNull();
  expect(
    evidenceView({
      ...searchRecord,
      rawPayload: {
        ...(searchRecord.rawPayload as Record<string, unknown>),
        query: "<script>alert(1)</script>",
      },
    }).rawPayload,
  ).toBeNull();
});

it("TC-F3-01: projects whitelisted Chinese metricLabel for quant:calc without exposing expression", () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["price / eps", "市盈率 (PE)"],
    ["net_income / equity", "净资产收益率 (ROE)"],
    ["(rev_2025 - rev_2024) / rev_2024", "营收增速"],
    ["operating_cash_flow - capex", "自由现金流 (FCF)"],
  ];

  for (const [expression, expectedLabel] of cases) {
    const calcRecord: EvidenceRecord = {
      ...record,
      kind: "compute",
      source: "quant:calc",
      title: "Quant Calculation",
      rawPayload: {
        expression,
        value: 25.4,
        inputEvidenceIds: [record.evidenceId],
      },
    };
    const projected = evidenceView(calcRecord).rawPayload as Record<string, unknown>;
    expect(projected).toEqual({
      value: 25.4,
      inputEvidenceIds: [record.evidenceId],
      metricLabel: expectedLabel,
    });
    expect(projected).not.toHaveProperty("expression");
  }
});

it("TC-F3-02: omits metricLabel and expression for unrecognized quant:calc expressions", () => {
  const calcRecord: EvidenceRecord = {
    ...record,
    kind: "compute",
    source: "quant:calc",
    title: "Quant Calculation",
    rawPayload: {
      expression: "a + b * 2",
      value: 42,
    },
  };
  const projected = evidenceView(calcRecord).rawPayload as Record<string, unknown>;
  expect(projected).toEqual({ value: 42 });
  expect(projected.metricLabel).toBeUndefined();
  expect(JSON.stringify(projected)).not.toContain("a + b * 2");
  expect(inferQuantCalcMetricLabel({ expression: "speed + open" })).toBeUndefined();
});

it("TC-F3-02b: rejects forged metricLabel, scopes projection to quant:calc, and preserves idempotency", () => {
  // Forged metricLabel without expression is rejected and dropped
  const forgedOnly: EvidenceRecord = {
    ...record,
    kind: "compute",
    source: "quant:calc",
    rawPayload: {
      metricLabel: "<script>alert(1)</script>",
      value: 10,
    },
  };
  const forgedProjected = evidenceView(forgedOnly).rawPayload as Record<string, unknown>;
  expect(forgedProjected).toEqual({ value: 10 });
  expect(forgedProjected).not.toHaveProperty("metricLabel");
  expect(JSON.stringify(forgedProjected)).not.toContain("<script>");

  // Non-quant:calc compute records never output metricLabel even with matching expression or label
  const riskRecord: EvidenceRecord = {
    ...record,
    kind: "compute",
    source: "quant:risk",
    rawPayload: {
      expression: "price / eps",
      metricLabel: "市盈率 (PE)",
      volatility_pct: 18.5,
    },
  };
  const riskProjected = evidenceView(riskRecord).rawPayload as Record<string, unknown>;
  expect(riskProjected).toEqual({ volatility_pct: 18.5 });
  expect(riskProjected).not.toHaveProperty("metricLabel");
  expect(riskProjected).not.toHaveProperty("expression");

  // Re-projecting an already projected quant:calc record preserves the whitelisted metricLabel idempotently
  const firstProjection = evidenceView({
    ...record,
    kind: "compute",
    source: "quant:calc",
    rawPayload: {
      expression: "price / eps",
      value: 30.2,
    },
  });
  expect(firstProjection.rawPayload).toEqual({
    value: 30.2,
    metricLabel: "市盈率 (PE)",
  });
  const secondProjection = evidenceView(firstProjection);
  expect(secondProjection.rawPayload).toEqual({
    value: 30.2,
    metricLabel: "市盈率 (PE)",
  });
});

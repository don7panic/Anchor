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

it("EV-01: projects eastmoney:fundamentals with strict whitelist, XSS/BiDi sanitization, cross-field URL checks, HK enforcement, and truncation", () => {
  const makePeriod = (reportDate: string, extra?: Record<string, unknown>) => ({
    reportDate,
    reportType: "年报\u202e<script>",
    noticeDate: "2026-04-01",
    revenue: 170_000_000_000,
    revenueYoY: 15.2,
    netProfit: 86_000_000_000,
    netProfitYoY: 16.1,
    deductedNetProfit: 85_000_000_000,
    deductedNetProfitYoY: 15.8,
    epsBasic: 68.5,
    epsDiluted: 68.5,
    epsDeducted: 67.9,
    bvps: 190.2,
    ocfPerShare: 72.1,
    capitalReservePerShare: 1.1,
    undistributedProfitPerShare: 150.3,
    roeWeighted: 35.4,
    roeDiluted: 34.9,
    roa: 28.1,
    grossMargin: 91.9,
    netMargin: 52.3,
    debtToAssetRatio: 19.2,
    currentRatio: 4.5,
    quickRatio: 3.1,
    equityMultiplier: 1.24,
    operatingCashFlowToRevenue: 0.55,
    operatingCashFlowToNetProfit: 1.05,
    inventoryTurnoverDays: 820.5,
    receivablesTurnoverDays: 2.3,
    rawHtml: "<img src=x onerror=alert(1)>",
    ...extra,
  });

  const makeForecast = (reportDate: string, extra?: Record<string, unknown>) => ({
    reportDate,
    noticeDate: "2026-01-15",
    metricName: "归母净利润\u0000<tag>",
    forecastType: "预增\u202e",
    lowerAmount: 85_000_000_000,
    upperAmount: 88_000_000_000,
    lowerChangePct: 14.0,
    upperChangePct: 18.0,
    summary: `<script>alert(1)</script>\u0000\u202e${"业绩稳健增长".repeat(60)}`,
    secret: "drop-me",
    ...extra,
  });

  // Include __proto__ own key via JSON.parse + unknown fields
  const rawA = JSON.parse(
    '{"__proto__":{"polluted":true},"rawHtml":"<div>bad</div>","secret":"top-secret"}',
  ) as Record<string, unknown>;
  Object.assign(rawA, {
    provider: "eastmoney",
    market: "a_share",
    ticker: "600519.SS",
    securityCode: "600519",
    name: "<script>贵州茅台\u0000\u202e</script>",
    reportingCurrency: "CNY",
    valuationCurrency: "CNY",
    periods: Array.from({ length: 15 }, (_, i) =>
      makePeriod(`2026-${String((i % 12) + 1).padStart(2, "0")}-28`, {
        ...(i === 0 ? { revenueYoY: Number.NaN } : {}),
      }),
    ),
    forecasts: Array.from({ length: 9 }, (_, i) => makeForecast(`2026-0${(i % 9) + 1}-15`)),
    asOf: "2026-12-29T08:00:00.000Z",
    sourceUrl: "https://data.eastmoney.com/bbsj/yjbb/600519.html",
    coverage: {
      source: "eastmoney:fundamentals",
      requestedPeriods: 12,
      returnedPeriods: 15,
      returnedForecasts: 9,
      droppedMalformedRows: 1,
      empty: false,
      gaps: ["forecast_empty", "unknown_injected_gap"],
      extra: "strip-me",
    },
  });

  const aRecord: EvidenceRecord = {
    ...record,
    source: "eastmoney:fundamentals",
    title: "Eastmoney Fundamentals: 600519.SS",
    url: "https://data.eastmoney.com/bbsj/yjbb/600519.html",
    rawPayload: rawA,
  };

  const viewA = evidenceView(aRecord);
  expect(viewA.url).toBe("https://data.eastmoney.com/bbsj/yjbb/600519.html");
  const payloadA = viewA.rawPayload as Record<string, unknown>;
  expect(payloadA).not.toBeNull();
  expect(Object.hasOwn(payloadA, "__proto__")).toBe(false);
  expect(payloadA).not.toHaveProperty("rawHtml");
  expect(payloadA).not.toHaveProperty("secret");
  expect(payloadA.name).toBe("script贵州茅台/script");
  expect(JSON.stringify(payloadA)).not.toMatch(/[<>]|\p{Cc}|\u202e/u);
  expect(payloadA.reportingCurrency).toBe("CNY");
  expect(payloadA.valuationCurrency).toBe("CNY");

  const periodsA = payloadA.periods as Array<Record<string, unknown>>;
  expect(periodsA).toHaveLength(12);
  expect(periodsA[0]?.revenueYoY).toBeNull();
  expect(periodsA[0]).not.toHaveProperty("rawHtml");
  expect(periodsA[0]?.reportType).toBe("年报script");

  const forecastsA = payloadA.forecasts as Array<Record<string, unknown>>;
  expect(forecastsA).toHaveLength(6);
  expect(forecastsA[0]).not.toHaveProperty("secret");
  expect((forecastsA[0]?.summary as string).length).toBeLessThanOrEqual(240);
  expect(forecastsA[0]?.metricName).toBe("归母净利润tag");
  expect(forecastsA[0]?.forecastType).toBe("预增");

  expect(payloadA.coverage).toEqual({
    source: "eastmoney:fundamentals",
    requestedPeriods: 12,
    returnedPeriods: 12,
    returnedForecasts: 6,
    droppedMalformedRows: 1,
    empty: false,
    gaps: ["forecast_empty"],
  });

  // Cross-field sourceUrl / market / securityCode mismatch must be rejected
  expect(
    evidenceView({
      ...aRecord,
      rawPayload: {
        ...rawA,
        sourceUrl: "https://data.eastmoney.com/bbsj/yjbb/000001.html",
      },
    }).rawPayload,
  ).toBeNull();
  expect(
    evidenceView({
      ...aRecord,
      rawPayload: {
        ...rawA,
        sourceUrl: "https://quote.eastmoney.com/hk/00700.html",
      },
    }).rawPayload,
  ).toBeNull();
  expect(
    evidenceView({
      ...aRecord,
      rawPayload: {
        ...rawA,
        securityCode: "000001",
      },
    }).rawPayload,
  ).toBeNull();
  expect(
    evidenceView({
      ...aRecord,
      rawPayload: {
        ...rawA,
        market: "hk_equity",
      },
    }).rawPayload,
  ).toBeNull();

  // HK equity forces reportingCurrency: null, valuationCurrency: "HKD", forecasts: [], and reporting_currency_unverified gap
  const hkRecord: EvidenceRecord = {
    ...aRecord,
    url: "https://quote.eastmoney.com/hk/00700.html",
    rawPayload: {
      provider: "eastmoney",
      market: "hk_equity",
      ticker: "0700.HK",
      securityCode: "00700",
      name: "腾讯控股",
      reportingCurrency: "HKD", // tampered: must be forced to null
      valuationCurrency: "CNY", // tampered: must be forced to HKD
      periods: [makePeriod("2025-12-31")],
      forecasts: [makeForecast("2026-03-31")], // tampered: must be forced to []
      asOf: "2026-12-29T08:00:00.000Z",
      sourceUrl: "https://quote.eastmoney.com/hk/00700.html",
      coverage: {
        source: "eastmoney:fundamentals",
        requestedPeriods: 6,
        returnedPeriods: 1,
        returnedForecasts: 1,
        droppedMalformedRows: 0,
        empty: false,
        gaps: [],
      },
    },
  };
  const viewHk = evidenceView(hkRecord);
  expect(viewHk.url).toBe("https://quote.eastmoney.com/hk/00700.html");
  const payloadHk = viewHk.rawPayload as Record<string, unknown>;
  expect(payloadHk.reportingCurrency).toBeNull();
  expect(payloadHk.valuationCurrency).toBe("HKD");
  expect(payloadHk.forecasts).toEqual([]);
  expect((payloadHk.coverage as { gaps: string[] }).gaps).toContain(
    "reporting_currency_unverified",
  );
  expect((payloadHk.coverage as { gaps: string[] }).gaps).toContain(
    "forecast_not_supported_for_hk",
  );
  expect((payloadHk.coverage as { returnedForecasts: number }).returnedForecasts).toBe(0);

  // Disallowed yjbb URLs rejected by publicUrl
  expect(
    evidenceView({ ...aRecord, url: "http://data.eastmoney.com/bbsj/yjbb/600519.html" }).url,
  ).toBeNull();
  expect(
    evidenceView({ ...aRecord, url: "https://data.eastmoney.com/bbsj/yjbb/600519.html?x=1" }).url,
  ).toBeNull();
  expect(
    evidenceView({ ...aRecord, url: "https://data.eastmoney.com/bbsj/yjbb/00700.html" }).url,
  ).toBeNull();
});

it("EV-02: projects eastmoney:announcements with cross-field URL checks, text sanitization, publishedAt validation, truncation, and full_text_unavailable", () => {
  const validArt = (index: number) => `AN20260401000000${String(index).padStart(4, "0")}`;
  const validUrl = (code: string, artCode: string) =>
    `https://data.eastmoney.com/notices/detail/${code}/${artCode}.html`;

  const announcementsRecord: EvidenceRecord = {
    ...record,
    source: "eastmoney:announcements",
    title: "Eastmoney Announcements: 600519.SS",
    url: "https://data.eastmoney.com/notices/stock/600519.html",
    rawPayload: {
      provider: "eastmoney",
      market: "a_share",
      ticker: "600519.SS",
      securityCode: "600519",
      category: "financial_report",
      page: 1,
      limit: 20,
      totalHits: 120,
      items: [
        // Valid item with XSS/control/BiDi in title and overlong title + categories
        {
          artCode: validArt(1),
          title: `<script>alert(1)</script>\u0000\u202e${"年度报告摘要".repeat(50)}`,
          noticeDate: "2026-04-01",
          publishedAt: "2026-04-01 18:30:00",
          categories: [
            "定期报告<tag>",
            "定期报告<tag>",
            "年报\u202e",
            "分类3",
            "分类4",
            "分类5",
            "分类6-over-limit",
          ],
          url: validUrl("600519", validArt(1)),
          secretField: "strip-me",
        },
        // Valid item with invalid publishedAt (bad Gregorian date) -> publishedAt becomes null
        {
          artCode: validArt(2),
          title: "临时公告-非法发布时间1",
          noticeDate: "2026-04-02",
          publishedAt: "2026-02-30 12:00:00",
          categories: [],
          url: validUrl("600519", validArt(2)),
        },
        // Valid item with invalid publishedAt (hour 25) -> publishedAt becomes null
        {
          artCode: validArt(3),
          title: "临时公告-非法发布时间2",
          noticeDate: "2026-04-03",
          publishedAt: "2026-04-03 25:00:00",
          categories: [],
          url: validUrl("600519", validArt(3)),
        },
        // Dropped: javascript: URL
        {
          artCode: validArt(90),
          title: "恶意链接",
          noticeDate: "2026-04-01",
          publishedAt: null,
          categories: [],
          url: "javascript:alert(1)",
        },
        // Dropped: third-party domain URL
        {
          artCode: validArt(91),
          title: "第三方域名",
          noticeDate: "2026-04-01",
          publishedAt: null,
          categories: [],
          url: `https://evil.example/notices/detail/600519/${validArt(91)}.html`,
        },
        // Dropped: cross-stock URL mismatch (000001 instead of 600519)
        {
          artCode: validArt(92),
          title: "跨股篡改URL",
          noticeDate: "2026-04-01",
          publishedAt: null,
          categories: [],
          url: validUrl("000001", validArt(92)),
        },
        // Dropped: mismatched artCode in URL
        {
          artCode: validArt(93),
          title: "artCode不匹配URL",
          noticeDate: "2026-04-01",
          publishedAt: null,
          categories: [],
          url: validUrl("600519", validArt(99)),
        },
        // 22 more valid items to test truncation at 20
        ...Array.from({ length: 22 }, (_, i) => {
          const art = validArt(10 + i);
          return {
            artCode: art,
            title: `公告 #${i + 1}`,
            noticeDate: "2026-03-15",
            publishedAt: "2026-03-15 09:00:00",
            categories: ["公告"],
            url: validUrl("600519", art),
          };
        }),
      ],
      asOf: "2026-12-29T08:00:00.000Z",
      sourceUrl: "https://data.eastmoney.com/notices/stock/600519.html",
      coverage: {
        source: "eastmoney:announcements",
        requestedLimit: 20,
        requestedPage: 1,
        returnedItems: 25,
        droppedMalformedRows: 0,
        empty: false,
        gaps: ["unknown_gap"], // tampered: full_text_unavailable omitted
      },
      leaked: "must-strip",
    },
  };

  const view = evidenceView(announcementsRecord);
  expect(view.url).toBe("https://data.eastmoney.com/notices/stock/600519.html");
  const payload = view.rawPayload as Record<string, unknown>;
  expect(payload).not.toBeNull();
  expect(payload).not.toHaveProperty("leaked");

  const items = payload.items as Array<Record<string, unknown>>;
  expect(items).toHaveLength(20);
  expect(items[0]?.artCode).toBe(validArt(1));
  expect((items[0]?.title as string).length).toBeLessThanOrEqual(200);
  expect(items[0]?.title).not.toMatch(/[<>]|\p{Cc}|\u202e/u);
  expect(items[0]?.publishedAt).toBe("2026-04-01 18:30:00");
  expect(items[0]?.categories).toEqual(["定期报告tag", "年报", "分类3", "分类4", "分类5"]);
  expect(items[0]).not.toHaveProperty("secretField");

  expect(items[1]?.publishedAt).toBeNull();
  expect(items[2]?.publishedAt).toBeNull();
  expect(items.some((it) => it.artCode === validArt(90))).toBe(false);
  expect(items.some((it) => it.artCode === validArt(91))).toBe(false);
  expect(items.some((it) => it.artCode === validArt(92))).toBe(false);
  expect(items.some((it) => it.artCode === validArt(93))).toBe(false);

  expect(payload.coverage).toEqual({
    source: "eastmoney:announcements",
    requestedLimit: 20,
    requestedPage: 1,
    returnedItems: 20,
    droppedMalformedRows: 0,
    empty: false,
    gaps: ["full_text_unavailable"],
  });

  // Cross-field sourceUrl mismatch rejected
  expect(
    evidenceView({
      ...announcementsRecord,
      rawPayload: {
        ...(announcementsRecord.rawPayload as Record<string, unknown>),
        sourceUrl: "https://data.eastmoney.com/notices/stock/000001.html",
      },
    }).rawPayload,
  ).toBeNull();

  // HK 5-digit stock and detail URLs allowed
  const hkDetailUrl = validUrl("00700", validArt(1));
  expect(
    evidenceView({
      ...announcementsRecord,
      url: "https://data.eastmoney.com/notices/stock/00700.html",
      rawPayload: {
        ...(announcementsRecord.rawPayload as Record<string, unknown>),
        market: "hk_equity",
        ticker: "0700.HK",
        securityCode: "00700",
        sourceUrl: "https://data.eastmoney.com/notices/stock/00700.html",
        items: [
          {
            artCode: validArt(1),
            title: "腾讯控股年度业绩公告",
            noticeDate: "2026-03-20",
            publishedAt: "2026-03-20 17:00:00",
            categories: ["业绩公告"],
            url: hkDetailUrl,
          },
        ],
      },
    }),
  ).toMatchObject({
    url: "https://data.eastmoney.com/notices/stock/00700.html",
    rawPayload: {
      market: "hk_equity",
      ticker: "0700.HK",
      securityCode: "00700",
      items: [{ artCode: validArt(1), url: hkDetailUrl }],
    },
  });
  expect(evidenceView({ ...announcementsRecord, url: hkDetailUrl }).url).toBe(hkDetailUrl);
});

it("EV-03: keeps ths_fuyao:* outbound evidence strictly rawPayload: null without passthrough", () => {
  const fuyaoRecord: EvidenceRecord = {
    ...record,
    source: "ths_fuyao:get_financial_report",
    title: "同花顺扶摇财务报告：600519.SH",
    summary: "已获取贵州茅台利润表关键指标。",
    asOf: "2026-12-29T08:00:00.000Z",
    url: "https://fuyao.aicubes.cn/mcp/a-share",
    rawPayload: {
      arbitrary: "upstream-data",
      html: "<script>alert(1)</script>",
      apiKey: "should-never-appear",
    },
  };

  const view = evidenceView(fuyaoRecord);
  expect(view.rawPayload).toBeNull();
  expect(view.url).toBeNull();
  expect(view.title).toBe(fuyaoRecord.title);
  expect(view.summary).toBe(fuyaoRecord.summary);
  expect(view.asOf).toBe(fuyaoRecord.asOf);

  const evt = eventView(
    {
      type: "evidence.recorded",
      seq: 9,
      schemaVersion: 1,
      timestamp: fuyaoRecord.createdAt,
      sessionId: fuyaoRecord.sessionId,
      evidenceId: fuyaoRecord.evidenceId,
      kind: fuyaoRecord.kind,
      source: fuyaoRecord.source,
      title: fuyaoRecord.title,
      summary: fuyaoRecord.summary,
      asOf: fuyaoRecord.asOf,
      url: fuyaoRecord.url,
    },
    fuyaoRecord,
  );
  expect(evt.rawPayload).toBeNull();
  expect(evt.url).toBeNull();

  const frozen = reportView({
    schemaVersion: 1,
    sessionId: fuyaoRecord.sessionId,
    markdown: "[ev_aaaa1111]",
    frozenEvidence: [fuyaoRecord],
    audit: {
      validCitations: [fuyaoRecord.evidenceId],
      missingCitations: [],
      unusedEvidenceIds: [],
    },
  });
  expect(frozen.frozenEvidence[0]?.rawPayload).toBeNull();
  expect(frozen.frozenEvidence[0]?.url).toBeNull();
});

it("DCF-04: allows validated DCF input fields and strips malicious or invalid fields", () => {
  const validDcfRecord: EvidenceRecord = {
    ...record,
    kind: "compute",
    source: "quant:dcf",
    rawPayload: {
      enterprise_value: 20_000,
      equity_value: 20_200,
      discount_pct: 9.5,
      terminal_growth_pct: 2.5,
      net_debt: -200,
      shares: 100,
      market_cap: 15_000,
      mid_year: true,
      base: 1000,
      stages: [
        { years: 3, growth_pct: 8, note: "<script>alert(1)</script>" },
        { years: 2, growth_pct: 5 },
      ],
      note: "<script>alert(1)</script>",
      unknownField: "should-be-dropped",
    },
  };

  expect(evidenceView(validDcfRecord).rawPayload).toEqual({
    enterprise_value: 20_000,
    equity_value: 20_200,
    discount_pct: 9.5,
    terminal_growth_pct: 2.5,
    net_debt: -200,
    shares: 100,
    market_cap: 15_000,
    mid_year: true,
    base: 1000,
    stages: [
      { years: 3, growth_pct: 8 },
      { years: 2, growth_pct: 5 },
    ],
  });

  const invalidMidYearRecord: EvidenceRecord = {
    ...validDcfRecord,
    rawPayload: {
      enterprise_value: 20_000,
      discount_pct: 9.5,
      terminal_growth_pct: 2.5,
      net_debt: -200,
      mid_year: "yes",
      note: "<script>",
    },
  };

  const projectedInvalid = evidenceView(invalidMidYearRecord).rawPayload;
  expect(projectedInvalid).toEqual({
    enterprise_value: 20_000,
    discount_pct: 9.5,
    terminal_growth_pct: 2.5,
    net_debt: -200,
  });
  expect(projectedInvalid).not.toHaveProperty("mid_year");
  expect(projectedInvalid).not.toHaveProperty("note");
});

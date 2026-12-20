import type { EvidenceRecord } from "@anchor/shared";
import { expect, it } from "vitest";
import { eventView, evidenceView } from "../src/server/evidence-view.js";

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

it("preserves only public SEC identity and exact fiscal observation context", () => {
  const sec: EvidenceRecord = {
    ...record,
    source: "sec:company_facts",
    title: "SEC EDGAR Company Facts: AAPL",
    url: "https://www.sec.gov/edgar/browse/?CIK=0000320193",
    rawPayload: {
      ticker: "AAPL",
      cik: "0000320193",
      entityName: "Apple Inc.",
      token: "secret",
      metrics: {
        revenue: {
          value: 10,
          unit: "USD",
          start: "2025-09-28",
          end: "2026-09-26",
          fy: 2026,
          fp: "FY",
          filed: "2026-11-01",
        },
        cash: { value: 12, unit: "USD", end: "2026-09-26", fy: 2026, fp: "Q3" },
        netIncome: { value: 9, unit: "USD", fp: "secret", fy: "secret" },
      },
    },
  };
  expect(evidenceView(sec).rawPayload).toEqual({
    ticker: "AAPL",
    cik: "0000320193",
    metrics: {
      revenue: {
        value: 10,
        unit: "USD",
        start: "2025-09-28",
        end: "2026-09-26",
        fy: 2026,
        fp: "FY",
        filed: "2026-11-01",
      },
      cash: { value: 12, unit: "USD", end: "2026-09-26", fy: 2026, fp: "Q3" },
      netIncome: { value: 9, unit: "USD" },
    },
  });
  expect(
    evidenceView({ ...sec, rawPayload: { ticker: "https://private.example", cik: "secret" } })
      .rawPayload,
  ).toEqual({});
});

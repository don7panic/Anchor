import type { EvidenceRecord } from "@anchor/shared";
import { expect, it } from "vitest";
import { eventView, evidenceView, reportView } from "../src/server/evidence-view.js";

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
